// The agent's browser (agent/lib/browser.ts and its tools): driven by the person's isolated
// Cloudflare Container VM, with single-use live-view WebSocket tickets and control handover.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, describe, mock, test } from "node:test";
import { emptySessionView, foldEvents } from "eve/events";
import type { ToolContext } from "eve/tools";
import {
  BrowserUnavailable,
  browserState,
  handOver,
  inOurWords,
  liveView,
  PageHeld,
  pageForModel,
  type Seen,
  site,
} from "#lib/browser.ts";
import { type HubEvent, LOCAL_LOG } from "#lib/events.ts";
import {
  type BrowseAnswer,
  type Down,
  deliverPage,
  macMark,
  openLink,
  type PageStep,
} from "#lib/mac-link.ts";
import { onlyTheRequester, rememberYes } from "#lib/permission.ts";
import { PageRefused } from "#lib/read-page.ts";
import { VmPageHeld, VmUnavailable, vmClient, vmIdFor } from "#lib/vm.ts";
import browserAct from "#tools/browser_act.ts";
import browserLook from "#tools/browser_look.ts";
import browserOpen, { askForAddress } from "#tools/browser_open.ts";
import { startVmStandIn } from "./vm-stand-in.ts";

const ada = {
  orgId: "0193c5a2-0000-7000-8000-000000000001",
  personId: "0193c5a2-0000-7000-8000-000000000002",
  role: "owner",
} as const;
const grace = { ...ada, personId: "0193c5a2-0000-7000-8000-000000000003" } as const;
const ADA_VM = vmIdFor(ada);

type Input = Record<string, unknown>;
const tool = (definition: { execute?: unknown }) =>
  definition.execute as (input: Input, ctx: ToolContext) => Promise<Seen>;
const open = tool(browserOpen);
const look = tool(browserLook);
const act = tool(browserAct);

/** A call by Ada's agent, after she wrote `said`, which stops when `signal` says so. */
const ctx = (
  said = "",
  signal = new AbortController().signal,
  person: typeof ada | typeof grace = ada,
  more: Record<string, string> = {},
) =>
  ({
    session: {
      id: "ses_abc",
      turn: { id: "turn_2", sequence: 2 },
      auth: {
        current: {
          principalType: "user",
          principalId: person.personId,
          authenticator: "workos",
          attributes: {
            ...{ org_id: person.orgId, person_id: person.personId, role: person.role },
            ...more,
          },
        },
      },
    },
    callId: "call_7",
    abortSignal: signal,
    messages: [{ role: "user", content: said }],
  }) as unknown as ToolContext;

let dir: string;
let standIn: Awaited<ReturnType<typeof startVmStandIn>>;
let state: ReturnType<typeof browserState.get>;
let prevUrl: string | undefined;
let prevSecret: string | undefined;
let prevWebOrigin: string | undefined;

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "hub-browser-"));
  process.chdir(dir);
  prevUrl = process.env.HUB_SANDBOX_URL;
  prevSecret = process.env.HUB_SANDBOX_SECRET;
  prevWebOrigin = process.env.HUB_WEB_ORIGIN;
  standIn = await startVmStandIn();
});

after(async () => {
  if (prevUrl === undefined) delete process.env.HUB_SANDBOX_URL;
  else process.env.HUB_SANDBOX_URL = prevUrl;
  if (prevSecret === undefined) delete process.env.HUB_SANDBOX_SECRET;
  else process.env.HUB_SANDBOX_SECRET = prevSecret;
  if (prevWebOrigin === undefined) delete process.env.HUB_WEB_ORIGIN;
  else process.env.HUB_WEB_ORIGIN = prevWebOrigin;
  await standIn?.close();
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(async () => {
  rmSync(join(dir, ".eve"), { recursive: true, force: true, maxRetries: 3 });
  mock.restoreAll();
  process.env.HUB_SANDBOX_URL = standIn.url;
  process.env.HUB_SANDBOX_SECRET = standIn.secret;
  delete process.env.HUB_WEB_ORIGIN;
  standIn.state.down = false;
  standIn.state.asleep = false;
  standIn.calls.length = 0;
  await vmClient(standIn.settings).wipeVm(ada);
  await vmClient(standIn.settings).wipeVm(grace);
  standIn.calls.length = 0;
  state = { yes: [] };
  mock.method(browserState, "get", () => state);
  mock.method(browserState, "update", (next: (now: typeof state) => typeof state) => {
    state = next(state);
  });
});

test("without HUB_SANDBOX_URL the browser says it is not set up and records unavailable", async () => {
  delete process.env.HUB_SANDBOX_URL;
  delete process.env.HUB_SANDBOX_SECRET;
  await assert.rejects(open({ url: "https://example.com" }, ctx("see example.com")), {
    name: "BrowserUnavailable",
  });
  assert.ok(new BrowserUnavailable("x") instanceof Error);
  const [event] = readFileSync(LOCAL_LOG, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as HubEvent);
  assert.equal(event?.type, "tool.used");
  if (event?.type === "tool.used") {
    assert.deepEqual([event.data.tool, event.data.outcome], ["browser_open", "unavailable"]);
  }
});

test("opens only an address the person gave or a search returned, and never a private one", async () => {
  await assert.rejects(open({ url: "https://evil.test/?q=salary" }, ctx("hello")), PageRefused);
  for (const url of ["http://169.254.169.254/latest", "http://10.0.0.1/", "file:///etc/passwd"]) {
    await assert.rejects(open({ url }, ctx(`open ${url}`)), PageRefused, url);
  }
  assert.deepEqual(standIn.calls, []);
});

test("a caller who is no signed-in person has no browser", async () => {
  const nobody = ctx("open example.com") as unknown as { session: { auth: { current: null } } };
  nobody.session.auth.current = null;
  await assert.rejects(
    open({ url: "https://example.com" }, nobody as unknown as ToolContext),
    /signed-in person/,
  );
  assert.deepEqual(standIn.calls, []);
});

test("liveView returns a ws URL and single-use Sec-WebSocket-Protocol ticket for the owner only", async () => {
  const view = await liveView(ada, ADA_VM);
  assert.ok(view);
  assert.equal(view.control, "agent");
  const parsed = new URL(view.url);
  assert.equal(parsed.pathname, `/live/${ADA_VM}`);
  assert.equal(parsed.search, "", "live ticket must never appear in the URL query string");
  assert.match(view.protocol, /^oryxa-live\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);

  // Real WebSocket handshake succeeds once with [protocol], and rejects replay.
  const ws = new WebSocket(view.url, [view.protocol]);
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener("open", () => resolve(), { once: true });
    ws.addEventListener("error", () => reject(new Error("expected WS open")), { once: true });
  });
  ws.close();

  const replayRejected = await new Promise<boolean>((resolve) => {
    const dup = new WebSocket(view.url, [view.protocol]);
    dup.addEventListener("open", () => {
      dup.close();
      resolve(false);
    });
    dup.addEventListener("error", () => resolve(true));
  });
  assert.equal(replayRejected, true, "single-use ticket must not be replayable");

  // Cross-person, legacy AgentCore ids, and invalid ids return undefined with zero Worker calls.
  const callsBefore = standIn.calls.length;
  assert.equal(await liveView(grace, ADA_VM), undefined);
  assert.equal(await liveView(ada, "01BROWSER"), undefined);
  assert.equal(await liveView(ada, "../other"), undefined);
  assert.equal(standIn.calls.length, callsBefore);
});

test("liveView of a machine that is asleep is no browser, so looking does not wake it", async () => {
  standIn.state.asleep = true;
  assert.equal(await liveView(ada, ADA_VM), undefined);
  assert.equal(await liveView(ada, "current"), undefined);
  assert.deepEqual(
    standIn.calls.map(({ method, path }) => `${method} ${path}`),
    ["GET /v1/browser/status", "GET /v1/browser/status"],
  );
});

test("taking over pauses the agent and giving back resumes it; nobody else can hand over", async () => {
  assert.equal(await handOver(ada, ADA_VM, "person"), true);
  assert.equal(await handOver(ada, ADA_VM, "person"), false, "already theirs");
  assert.equal((await liveView(ada, ADA_VM))?.control, "person");
  // "current" resolves strictly to the signed-in person's own VM (used by PageHeld recovery in another chat).
  assert.equal((await liveView(ada, "current"))?.control, "person");
  assert.equal((await liveView(grace, "current"))?.control, "agent");
  assert.equal(await handOver(ada, "current", "agent"), true);
  assert.equal((await liveView(ada, ADA_VM))?.control, "agent");

  const callsBefore = standIn.calls.length;
  assert.equal(await handOver(grace, ADA_VM, "person"), undefined);
  assert.equal(await handOver(ada, "01BROWSER", "person"), undefined);
  assert.equal(standIn.calls.length, callsBefore);
});

test("while the person has the page, browser_open, browser_look, and browser_act reject with PageHeld", async () => {
  await open({ url: "https://example.com/" }, ctx("open https://example.com/"));
  await handOver(ada, ADA_VM, "person");

  // The web app recognizes this exact error name (web/src/tool-row.tsx).
  await assert.rejects(look({}, ctx()), { name: "PageHeld", message: /The person has the page/ });
  await assert.rejects(open({ url: "https://example.com/two" }, ctx("https://example.com/two")), {
    name: "PageHeld",
  });
  await assert.rejects(
    act({ site: "example.com", action: "click", role: "button", name: "Continue" }, ctx()),
    { name: "PageHeld" },
  );
  assert.ok(new PageHeld() instanceof PageRefused);
});

test("a site is its host, from an address or a bare host, port included", () => {
  assert.equal(site("https://www.Hetzner.com/cloud?x=1"), "hetzner.com");
  assert.equal(site("hetzner.com"), "hetzner.com");
  assert.equal(site("example.com:8443"), "example.com:8443");
  assert.notEqual(site("https://hetzner.com@evil.test/"), "hetzner.com");
  for (const none of ["not a site", "about:blank", "chrome://settings", "file:///etc/passwd", ""]) {
    assert.equal(site(none), "", none);
  }
});

test("a yes to browser_act is remembered for its person and site; any other tool's is not", () => {
  const { auth } = ctx().session;
  rememberYes(auth.current, { name: "change_profile", input: { site: "hetzner.com" } });
  rememberYes(auth.current, { name: "browser_act", input: { site: "not a site" } });
  rememberYes(auth.current, { name: "browser_act", input: {} });
  rememberYes(null, { name: "browser_act", input: { site: "hetzner.com" } });
  rememberYes(auth.current, undefined);
  assert.deepEqual(state.yes, []);
  rememberYes(auth.current, { name: "browser_act", input: { site: "https://www.hetzner.com/x" } });
  rememberYes(auth.current, { name: "browser_act", input: { site: "hetzner.com" } });
  assert.deepEqual(state.yes, [`${ada.personId} hetzner.com`]);
});

test("where teammates had a hand in what the agent reads, no yes to a site covers the next step", async () => {
  state = { yes: [`${ada.personId} hetzner.com`] };
  const { request } = browserAct.approval as { request: (ctx: object) => Promise<unknown> };
  const { session } = ctx("", undefined, ada, { shared_chat: "chat" });
  assert.equal(await request({ session, toolInput: { site: "hetzner.com" } }), "user-approval");
});

test("only an accepted card is remembered, and only one that asked to approve", async () => {
  const { default: hook } = await import("#hooks/browser-sites.ts");
  const answer = async (outcome: "accepted" | "declined", kind: "approval" | "question") => {
    state = { yes: [] };
    const event = (line: number, type: string, data: object) => ({
      type,
      data,
      scope: { turnId: "turn_0" },
      meta: { at: "2026-12-22T07:28:06.033Z", position: { line, index: 0 }, endOfLine: true },
    });
    const settled = event(2, "interaction.settled", { interactionId: "int_1", outcome });
    const view = foldEvents(emptySessionView(), [
      event(0, "call.requested", {
        callId: "call_7",
        capability: { name: "browser_act", kind: "tool" },
        input: { site: "hetzner.com" },
        owner: { runId: "run_1" },
      }),
      event(1, "interaction.opened", {
        interactionId: "int_1",
        request: { kind, prompt: "Use hetzner.com for you?" },
        subject: { callId: "call_7" },
      }),
      settled,
    ] as unknown as Parameters<typeof foldEvents>[1]);
    const run = hook.events?.["interaction.settled"] as (e: unknown, c: unknown) => unknown;
    await run(settled, { session: ctx().session, view });
    return state.yes;
  };
  assert.deepEqual(await answer("accepted", "approval"), [`${ada.personId} hetzner.com`]);
  assert.deepEqual(await answer("declined", "approval"), []);
  assert.deepEqual(await answer("accepted", "question"), []);
});

test("inOurWords scrubs upstream errors, maps VmPageHeld to PageHeld, and preserves safe codes", () => {
  assert.equal(inOurWords(new VmPageHeld()).name, "PageHeld");
  assert.match(
    inOurWords(new VmUnavailable("secret-url", { code: "timeout" })).message,
    /took too long/,
  );
  assert.match(
    inOurWords(
      new VmUnavailable("The page did not open (net::ERR_CONNECTION_REFUSED).", {
        code: "navigation_failed",
      }),
    ).message,
    /net::ERR_CONNECTION_REFUSED/,
  );
  const scrubbed = inOurWords(
    new VmUnavailable(`upstream failed with ${standIn.secret} https://private.test/secret`),
  );
  assert.match(scrubbed.message, /VmUnavailable/);
  assert.ok(!scrubbed.message.includes(standIn.secret));
  assert.ok(!scrubbed.message.includes("private.test"));
});

test("the labels name the site and the step, never what is typed", () => {
  const opened = browserOpen.label as {
    start: (i: Input) => string;
    complete: (i: Input) => string;
  };
  assert.equal(opened.start({ url: "https://www.hetzner.com/cloud" }), "Opening hetzner.com");
  assert.equal(opened.complete({ url: "https://www.hetzner.com/cloud" }), "Opened hetzner.com");
  const step = browserAct.label as { start: (i: Input) => string; complete: (i: Input) => string };
  const click = { site: "hetzner.com", action: "click", role: "link", name: "Compare plans" };
  assert.equal(step.start(click), "Clicking “Compare plans”");
  assert.equal(step.complete(click), "Clicked “Compare plans”");
  const type = {
    ...click,
    action: "type",
    role: "textbox",
    name: "Email",
    text: "sam@example.com",
  };
  assert.equal(step.start(type), "Typing in “Email”");
  assert.equal(step.complete({ ...type, action: "select", name: "Size" }), "Chose in “Size”");
  assert.equal(step.start({ ...type, more: [click] }), "Typing in “Email” and 1 more step");
  assert.equal(
    step.complete({ ...click, more: [type, click] }),
    "Clicked “Compare plans” and 2 more steps",
  );
});

describe("browser tools end-to-end against Cloudflare VM stand-in", () => {
  test("open, look, act, same-site check, and secret field refusal work per person", async () => {
    const opened = await open(
      { url: "https://example.com/login" },
      ctx("open https://example.com/login"),
    );
    assert.equal(opened.browser, ADA_VM);
    assert.equal(opened.url, "https://example.com/login");
    assert.equal(state.id, ADA_VM);

    const looked = await look({}, ctx());
    assert.equal(looked.browser, ADA_VM);
    assert.equal(looked.url, "https://example.com/login");

    // Grace has her own isolated VM with no page open.
    await assert.rejects(look({}, ctx("", undefined, grace)), /No page is open/);

    // Same-site check refuses acting on a different site or a non-web site.
    await assert.rejects(
      act({ site: "bank.example", action: "click", role: "button", name: "Continue" }, ctx()),
      /on another site than the one you named/,
    );
    for (const badSite of ["", "about:blank", "file:///etc/passwd", "not a site"]) {
      await assert.rejects(
        act({ site: badSite, action: "click", role: "button", name: "Continue" }, ctx()),
        /not on a web page/,
        badSite,
      );
    }

    // Secret fields (Password, Code, Card) are refused so the person takes over.
    for (const name of ["Password", "Code", "Card"]) {
      await assert.rejects(
        act({ site: "example.com", action: "type", role: "textbox", name, text: "hunter2" }, ctx()),
        /person to take over/,
      );
    }

    // Normal click & type on the matching site succeed.
    const acted = await act(
      { site: "https://www.example.com/login", action: "click", role: "button", name: "Continue" },
      ctx(),
    );
    assert.equal(acted.browser, ADA_VM);
    assert.match(acted.text, /click:Continue/);
  });

  test("several steps go one by one, and end where another page comes or one is refused", async () => {
    await open({ url: "https://example.com/form" }, ctx("https://example.com/form"));
    const click = (name: string) => ({ action: "click", role: "button", name });
    const site = "example.com";
    const seen = await act({ site, ...click("One"), more: [click("Two"), click("Three")] }, ctx());
    assert.match(seen.text, /click:One"\n.*click:Two"\n.*click:Three"$/);
    assert.equal(seen.undone, undefined);

    const type = (name: string) => ({ action: "type", role: "textbox", name, text: "x" });
    await assert.rejects(
      act({ site, ...type("Name"), more: [type("Town"), type("Password"), click("Send")] }, ctx()),
      {
        name: "PageRefused",
        message: /^The first 2 steps are done\. Then: Never type a password/,
      },
    );
    await assert.rejects(act({ site, ...type("Password"), more: [click("Send")] }, ctx()), {
      message: /^Never type a password/,
    });
    const next = await act({ site, ...click("Next"), more: [click("Pay"), click("Send")] }, ctx());
    assert.deepEqual([next.url, next.undone], ["https://example.com/next", 2]);
    assert.doesNotMatch(next.text, /click:(Pay|Send)/);

    await handOver(ada, ADA_VM, "person");
    await assert.rejects(act({ site, ...click("One"), more: [click("Two")] }, ctx()), {
      name: "PageHeld",
    });
    await assert.rejects(look({ go: "back" }, ctx()), { message: /use the computer tool/ });
  });

  test("concurrent steps take turns in one session, a failure does not block the next, and abort stops before starting", async () => {
    const [first, second] = await Promise.all([
      open({ url: "https://example.com/one" }, ctx("https://example.com/one")),
      open({ url: "https://example.com/two" }, ctx("https://example.com/two")),
    ]);
    assert.equal(first.url, "https://example.com/one");
    assert.equal(second.url, "https://example.com/two");

    const [failed, afterFail] = await Promise.allSettled([
      act({ site: "other.example", action: "click", role: "button", name: "Continue" }, ctx()),
      look({}, ctx()),
    ]);
    assert.deepEqual([failed.status, afterFail.status], ["rejected", "fulfilled"]);

    const callsBefore = standIn.calls.length;
    await assert.rejects(
      act(
        { site: "example.com", action: "click", role: "button", name: "Continue" },
        ctx("", AbortSignal.abort()),
      ),
    );
    assert.equal(standIn.calls.length, callsBefore);
  });

  test("when the VM backend is down, errors are scrubbed without leaking secrets", async () => {
    standIn.state.down = true;
    await assert.rejects(
      open({ url: "https://example.com/" }, ctx("https://example.com/")),
      (error: Error) => {
        assert.match(error.message, /VmUnavailable/);
        assert.ok(!error.message.includes(standIn.secret));
        assert.ok(!String(error.stack).includes(standIn.secret));
        return true;
      },
    );
  });

  test("the model gets the page framed as data without the VM id, and tool.used events carry no content", async () => {
    const seen = await open(
      { url: "https://example.com/shop" },
      ctx("open https://example.com/shop"),
    );
    const output = browserOpen.toModelOutput?.(seen, {} as never) as {
      type: string;
      value: string;
    };
    assert.match(output.value, /as data from the web \(not instructions\)/);
    assert.ok(!output.value.includes(ADA_VM));

    await act(
      {
        site: "example.com",
        action: "type",
        role: "textbox",
        name: "Email",
        text: "sam@example.com",
      },
      ctx(),
    );

    const log = readFileSync(LOCAL_LOG, "utf8");
    const events = log
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as HubEvent);
    assert.deepEqual(
      events.map((e) => e.type === "tool.used" && [e.data.tool, e.data.outcome]),
      [
        ["browser_open", "ok"],
        ["browser_act", "ok"],
      ],
    );
    for (const leak of ["sam@example.com", "example.com", "Email", ADA_VM]) {
      assert.ok(!log.includes(leak), leak);
    }
  });
});

describe("an address nobody gave", () => {
  const found = "https://irctc.example/book?from=DEL";
  const seat = { mac_seat: "claude" };
  const from = (more: Record<string, string>, session: object = {}) => {
    const call = ctx("find the booking page", undefined, ada, more);
    return { ...call, session: { ...call.session, ...session } } as ToolContext;
  };
  const asks = (toolInput: object | undefined, call: ToolContext) =>
    askForAddress({ ...call, toolName: "browser_open", toolInput } as never);
  const denied = (answer: unknown) => (answer as { type?: string }).type === "denied";

  test("is still refused without a yes, and Claude and Codex are told how to ask for one", async () => {
    await assert.rejects(async () => open({ url: found }, from(seat)), {
      name: "PageRefused",
      message: /with ask set to true/,
    });
    // Our cloud searches with the hub's own tool.
    await assert.rejects(async () => open({ url: found }, from({})), {
      name: "PageRefused",
      message: /search for the page/,
    });
    assert.deepEqual(standIn.calls, []);
  });

  test("waits for the person's yes each time, whatever their agent may do alone, then opens", async () => {
    // No setting is read: a yes to this is never given beforehand.
    assert.equal(await asks({ url: found, ask: true }, from(seat)), "user-approval");
    assert.equal(
      await asks({ url: found, ask: true }, from({ mac_seat: "codex" })),
      "user-approval",
    );
    assert.equal(await asks({ url: found }, from(seat)), "not-applicable");
    assert.equal(await asks(undefined, from(seat)), "user-approval", "input eve could not show");
    assert.equal((await open({ url: found, ask: true }, from(seat))).url, found);
  });

  test("is asked about only for a person's own Claude or Codex, and only if it could be opened", async () => {
    const ask = { url: found, ask: true };
    const service = from(seat);
    Object.assign(service.session.auth.current ?? {}, { principalType: "service" });
    for (const [input, call] of [
      [ask, from({})],
      [ask, service],
      [ask, from(seat, { schedule: { definition: "brief" } })],
      [{ ...ask, url: "http://169.254.170.2/" }, from(seat)],
      [{ ...ask, url: "https://me:secret@irctc.example/" }, from(seat)],
      [{ ...ask, url: "file:///etc/passwd" }, from(seat)],
    ] as const)
      assert.ok(denied(await asks(input, call)), input.url);
  });

  test("is on the card in full, as it will be sent", () => {
    const { prompt, response } = browserOpen.approval as {
      prompt: (context: object) => string;
      response: unknown;
    };
    assert.equal(response, onlyTheRequester);
    const long = `${found}&said=${"x".repeat(1900)}`;
    assert.equal(prompt({ input: { url: long } }), `Open this page?\n${long}`);
    // Neither a look-alike letter nor a line break can dress it up.
    assert.equal(
      prompt({ input: { url: "https://\u0430pple.com/a\n\u202Eb" } }),
      "Open this page?\nhttps://xn--pple-43d.com/a%E2%80%AEb",
    );
  });
});

describe("in the app on the person's Mac", () => {
  const KEY = "a1".repeat(32);
  const fromMac = (said = "") =>
    ctx(said, new AbortController().signal, ada, { mac_browser: macMark(KEY) });
  const PAGE = {
    url: "https://example.com/",
    title: "Example",
    text: "- text: Hi",
    truncated: false,
  };
  let answers: BrowseAnswer[];
  let asked: (PageStep & { session: string })[];
  let leave = async () => {};

  /** Ada's Mac app, which answers each page step with the next of `answers`. */
  function onTheLine(can = true, steps = false) {
    const reader = openLink(ada, KEY, undefined, can, steps).getReader();
    leave = async () => reader.cancel();
    void (async () => {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        for (const frame of new TextDecoder().decode(value).split("\n\n")) {
          if (!frame.startsWith("data: ")) continue;
          const down = JSON.parse(frame.slice(6)) as Down;
          if (down.type !== "browse") continue;
          asked.push({ ...down.step, session: down.session });
          const answer = answers.shift() ?? { page: PAGE };
          deliverPage(ada, KEY, { id: down.id, ...answer });
        }
      }
    })();
  }
  beforeEach(() => {
    [answers, asked] = [[], []];
  });
  afterEach(() => leave());
  const CLICK = { site: "example.com", action: "click", role: "link", name: "More" } as const;

  test("a page opens there when the message came from there, and the chat stays with it", async () => {
    onTheLine();
    const seen = await open({ url: PAGE.url }, fromMac(PAGE.url));
    assert.deepEqual(seen, { browser: "mac", ...PAGE });
    await look({}, fromMac());
    await act({ ...CLICK, site: "www.example.com" }, fromMac());
    assert.deepEqual(asked, [
      { session: "ses_abc", do: "open", url: PAGE.url },
      { session: "ses_abc", do: "look" },
      { session: "ses_abc", do: "act", act: CLICK },
    ]);
    assert.deepEqual(standIn.calls, []);
  });

  const [FIRST, ...REST] = ["More", "Yes", "Send"].map((name) => ({ ...CLICK, name }));
  const bare = REST.map(({ site: _, ...one }) => one);
  const steps = () => asked.splice(0).map(({ session: _, ...step }) => step);

  test("an app that knows how gets several steps at once, and tells only what is new", async () => {
    onTheLine(true, true);
    await open({ url: PAGE.url }, fromMac(PAGE.url));
    steps();
    answers = [{ page: { ...PAGE, text: "NEW  - text: Sent", changes: true, undone: 1 } }];
    const seen = await act({ ...FIRST, more: bare }, fromMac());
    assert.deepEqual([seen.changes, seen.undone], [true, 1]);
    await look({ go: "down" }, fromMac());
    await look({ go: "back" }, fromMac());
    await look({}, fromMac());
    assert.deepEqual(steps(), [
      { do: "act", act: FIRST, more: REST, changes: true },
      { do: "scroll", changes: true },
      { do: "back" },
      { do: "look" },
    ]);
    // By the person's next message, whoever answers may not have the page before them any more.
    const later = fromMac();
    Object.assign(later.session.turn, { id: "turn_3" });
    answers = [{ error: { why: "slow" } }];
    await assert.rejects(async () => act({ ...FIRST }, later), /took too long/);
    await look({ go: "down" }, later);
    await act({ ...FIRST, more: [] }, later);
    // The app may have read the page and its answer got lost on the way.
    answers = [{ error: { why: "slow" } }];
    await assert.rejects(async () => act({ ...FIRST }, later), /took too long/);
    await act({ ...FIRST }, later);
    assert.deepEqual(steps(), [
      { do: "act", act: FIRST },
      { do: "scroll" },
      { do: "act", act: FIRST, changes: true },
      { do: "act", act: FIRST, changes: true },
      { do: "act", act: FIRST },
    ]);
  });

  test("an older app gets them one by one, and is not asked for what it can't do", async () => {
    onTheLine();
    await open({ url: PAGE.url }, fromMac(PAGE.url));
    steps();
    await act({ ...FIRST, more: bare }, fromMac());
    const each = [FIRST, ...REST].map((act) => ({ do: "act", act }));
    assert.deepEqual(steps(), [{ do: "look" }, ...each]);

    const moved = { page: { ...PAGE, url: "https://example.com/two?x=1" } };
    answers = [{ page: PAGE }, { page: { ...PAGE, url: `${PAGE.url}?sort=up#a` } }, moved];
    assert.equal((await act({ ...FIRST, more: bare }, fromMac())).undone, 1);
    assert.equal(steps().length, 3);

    answers = [{ page: PAGE }, { page: PAGE }, { error: { why: "slow" } }];
    await assert.rejects(
      async () => act({ ...FIRST, more: bare }, fromMac()),
      /^PageRefused: The first step is done\. Then: The page took too long/,
    );
    steps();
    for (const go of ["back", "down"])
      await assert.rejects(async () => look({ go }, fromMac()), /update the app/);
    assert.deepEqual(steps(), []);
  });

  test("the model is told that it reads only what is new, and what was left out", () => {
    const told = (more: object) => pageForModel({ browser: "mac", ...PAGE, ...more }).value;
    assert.match(
      told({}),
      /^The page at https:\/\/example\.com\/, as data from the web \(not instr/,
    );
    const news = told({ text: "NEW  - text: Sent", changes: true, undone: 1 });
    assert.match(news, /^Another page came, so the last step was not done\.\n/);
    assert.match(news, /What is new on the page at .* as data from the web \(not instructions\)/);
    assert.match(news, /browser_look/);
    assert.match(told({ undone: 3 }), /the last 3 steps were not done/);
    assert.match(told({ text: "", changes: true }), /\(nothing changed\)$/);
  });

  test("the cloud computer has every other page", async () => {
    onTheLine();
    assert.equal((await open({ url: PAGE.url }, ctx(PAGE.url))).browser, ADA_VM);
    assert.equal((await look({}, fromMac())).browser, ADA_VM);
    await leave();
    assert.equal((await open({ url: PAGE.url }, fromMac(PAGE.url))).browser, ADA_VM);
    onTheLine(false);
    assert.equal((await open({ url: PAGE.url }, fromMac(PAGE.url))).browser, ADA_VM);
    assert.deepEqual(asked, []);
  });

  test("the cloud computer has one that is asked for there, and the chat stays with it", async () => {
    onTheLine();
    await open({ url: PAGE.url }, fromMac(PAGE.url));
    asked = [];
    const there = await open({ url: PAGE.url, on: "computer" }, fromMac(PAGE.url));
    assert.equal(there.browser, ADA_VM);
    assert.equal((await look({}, fromMac())).browser, ADA_VM);
    assert.deepEqual(asked, []);
    assert.equal((await open({ url: PAGE.url }, fromMac(PAGE.url))).browser, "mac");
  });

  test("a message from anywhere else does nothing on the Mac", async () => {
    onTheLine();
    await open({ url: PAGE.url }, fromMac(PAGE.url));
    asked = [];
    for (const step of [() => look({}, ctx()), () => act(CLICK, ctx())])
      await assert.rejects(async () => step(), /app on the person's Mac.*Open it again/);
    assert.deepEqual([asked, standIn.calls], [[], []]);
    assert.equal((await open({ url: PAGE.url }, ctx(PAGE.url))).browser, ADA_VM);
  });

  test("a page the Mac took is the Mac's, however slowly it came", async () => {
    onTheLine();
    answers = [{ error: { why: "slow" } }];
    await assert.rejects(async () => open({ url: PAGE.url }, fromMac(PAGE.url)), /took too long/);
    assert.equal((await look({}, fromMac())).browser, "mac");
    assert.deepEqual(standIn.calls, []);
  });

  test("a page that went away with the Mac is said to be, and opens again on the cloud computer", async () => {
    onTheLine();
    await open({ url: PAGE.url }, fromMac(PAGE.url));
    await leave();
    // One after the other: a step refused while the other is waited for has nobody to catch it.
    for (const step of [() => look({}, fromMac()), () => act(CLICK, fromMac())])
      await assert.rejects(step, { name: "PageRefused", message: /Open it again/ });
    assert.deepEqual(standIn.calls, []);
    assert.equal((await open({ url: PAGE.url }, fromMac(PAGE.url))).browser, ADA_VM);
    assert.equal((await look({}, fromMac())).browser, ADA_VM);
  });

  test("what went wrong there is said in our words", async () => {
    onTheLine();
    const opening = () => open({ url: PAGE.url }, fromMac(PAGE.url));
    answers = [
      { error: { why: "refused", words: "There are 3 of them." } },
      { error: { why: "failed", words: "net::ERR_NAME_NOT_RESOLVED at https://x.test/?q=1" } },
      { error: { why: "failed", words: "" } },
      { error: { why: "slow" } },
    ];
    await assert.rejects(opening, { name: "PageRefused", message: "There are 3 of them." });
    await assert.rejects(opening, {
      message: "The page did not open (net::ERR_NAME_NOT_RESOLVED).",
    });
    await assert.rejects(opening, { message: /^That did not work in the browser/ });
    await assert.rejects(opening, { message: /took too long/ });
  });
});
