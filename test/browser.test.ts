// The agent's browser (agent/lib/browser.ts and its tools): whose session it is, what it may open,
// how a page reads, and what it never reads. The pages are real, in a local Chromium; AWS is not.
import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, describe, mock, test } from "node:test";
import { BedrockAgentCoreClient } from "@aws-sdk/client-bedrock-agentcore";
import { emptySessionView, foldEvents } from "eve/events";
import type { ToolContext } from "eve/tools";
import type { Page } from "playwright-core";
import {
  BrowserUnavailable,
  browserState,
  handOver,
  liveView,
  type Seen,
  site,
} from "#lib/browser.ts";
import { type HubEvent, LOCAL_LOG } from "#lib/events.ts";
import { rememberYes } from "#lib/permission.ts";
import { PageRefused } from "#lib/read-page.ts";
import browserAct from "#tools/browser_act.ts";
import browserLook from "#tools/browser_look.ts";
import browserOpen from "#tools/browser_open.ts";

const ada = {
  orgId: "0193c5a2-0000-7000-8000-000000000001",
  personId: "0193c5a2-0000-7000-8000-000000000002",
  role: "owner",
} as const;
const grace = { ...ada, personId: "0193c5a2-0000-7000-8000-000000000003" } as const;
const ADA_NAME = "p0193c5a2000070008000000000000002";

type Input = Record<string, unknown>;
const tool = (definition: { execute?: unknown }) =>
  definition.execute as (input: Input, ctx: ToolContext) => Promise<Seen>;
const open = tool(browserOpen);
const look = tool(browserLook);
const act = tool(browserAct);

/** A call by Ada's agent, after she wrote `said`, which stops when `signal` says so. */
const ctx = (said = "", signal = new AbortController().signal) =>
  ({
    session: {
      id: "ses_abc",
      turn: { id: "turn_2", sequence: 2 },
      auth: {
        current: {
          principalType: "user",
          principalId: ada.personId,
          authenticator: "workos",
          attributes: { org_id: ada.orgId, person_id: ada.personId, role: "owner" },
        },
      },
    },
    callId: "call_7",
    abortSignal: signal,
    messages: [{ role: "user", content: said }],
  }) as unknown as ToolContext;

/** AWS, as far as these need it: one session, whose name and status a test may change. */
const cloud = {
  id: "01BROWSER",
  name: "",
  status: "READY",
  stream: "ENABLED",
  endpoint: "ws://127.0.0.1:1/",
  /** Nothing answers at the session's stream, until another is started. */
  stuck: false,
  /** Runs as AWS gets each command, which is before its answer. */
  gets: (_command: string) => {},
};
let sent: { command: string; input: Input }[] = [];
let state: ReturnType<typeof browserState.get>;

let dir: string;
before(() => {
  dir = mkdtempSync(join(tmpdir(), "hub-browser-"));
  process.chdir(dir);
  process.env.AWS_ACCESS_KEY_ID = "AKIDEXAMPLE";
  process.env.AWS_SECRET_ACCESS_KEY = "secret";
});
after(() => rmSync(dir, { recursive: true, force: true }));
beforeEach(() => {
  rmSync(join(dir, ".eve"), { recursive: true, force: true });
  mock.restoreAll();
  process.env.HUB_BROWSER_REGION = "ap-south-1";
  Object.assign(cloud, { id: "01BROWSER", name: "", status: "READY", stream: "ENABLED" });
  Object.assign(cloud, { stuck: false, gets: () => {} });
  sent = [];
  state = { yes: [] };
  mock.method(browserState, "get", () => state);
  mock.method(browserState, "update", (next: (now: typeof state) => typeof state) => {
    state = next(state);
  });
  mock.method(
    BedrockAgentCoreClient.prototype,
    "send",
    async (command: { constructor: { name: string }; input: Input }) => {
      sent.push({ command: command.constructor.name, input: command.input });
      cloud.gets(command.constructor.name);
      const update = command.input.streamUpdate as
        | { automationStreamUpdate: { streamStatus: string } }
        | undefined;
      cloud.stream = update?.automationStreamUpdate.streamStatus ?? cloud.stream;
      if (command.constructor.name === "StartBrowserSessionCommand") {
        if (cloud.name) cloud.id = "02BROWSER";
        Object.assign(cloud, { name: command.input.name, stuck: false });
      }
      return {
        sessionId: cloud.id,
        name: cloud.name,
        status: cloud.status,
        streams: {
          automationStream: {
            streamEndpoint: cloud.stuck ? "ws://127.0.0.1:1/" : cloud.endpoint,
            streamStatus: cloud.stream,
          },
          liveViewStream: {
            streamEndpoint:
              "https://bedrock-agentcore.ap-south-1.amazonaws.com/browser-streams/aws.browser.v1/sessions/01BROWSER/live-view",
          },
        },
      };
    },
  );
});
const commands = () => sent.map((s) => s.command.replace("BrowserSessionCommand", ""));

test("without a region the browser says it is not set up", async () => {
  delete process.env.HUB_BROWSER_REGION;
  await assert.rejects(open({ url: "https://example.com" }, ctx("see example.com")), {
    name: "BrowserUnavailable",
  });
  assert.ok(new BrowserUnavailable("x") instanceof Error);
});

test("opens only an address the person gave or a search returned, and never a private one", async () => {
  await assert.rejects(open({ url: "https://evil.test/?q=salary" }, ctx("hello")), PageRefused);
  for (const url of ["http://169.254.169.254/latest", "http://10.0.0.1/", "file:///etc/passwd"])
    await assert.rejects(open({ url }, ctx(`open ${url}`)), PageRefused, url);
  assert.deepEqual(sent, []);
});

test("a caller who is no signed-in person has no browser", async () => {
  const nobody = ctx("open example.com") as unknown as { session: { auth: { current: null } } };
  nobody.session.auth.current = null;
  await assert.rejects(
    open({ url: "https://example.com" }, nobody as unknown as ToolContext),
    /signed-in person/,
  );
  assert.deepEqual(sent, []);
});

test("the live picture is a short-lived signed address, for the person whose browser it is", async () => {
  cloud.name = ADA_NAME;
  const view = await liveView(ada, "01BROWSER");
  assert.equal(view?.control, "agent");
  const url = new URL(view?.url ?? "");
  assert.equal(url.host, "bedrock-agentcore.ap-south-1.amazonaws.com");
  assert.equal(url.searchParams.get("X-Amz-Expires"), "300");
  assert.match(url.searchParams.get("X-Amz-Signature") ?? "", /^[0-9a-f]{64}$/);
  // Someone else's, an ended one, and an id that is not one.
  assert.equal(await liveView(grace, "01BROWSER"), undefined);
  cloud.status = "TERMINATED";
  assert.equal(await liveView(ada, "01BROWSER"), undefined);
  const before = sent.length;
  assert.equal(await liveView(ada, "../other"), undefined);
  assert.equal(sent.length, before);
});

test("taking over stops the agent's stream and giving back starts it; nobody else can", async () => {
  cloud.name = ADA_NAME;
  assert.equal(await handOver(ada, "01BROWSER", "person"), true);
  assert.equal(await handOver(ada, "01BROWSER", "person"), false, "already theirs");
  assert.equal(await handOver(ada, "01BROWSER", "agent"), true);
  const updates = sent.filter((s) => s.command === "UpdateBrowserStreamCommand");
  assert.deepEqual(
    updates.map((u) => u.input.streamUpdate),
    [
      { automationStreamUpdate: { streamStatus: "DISABLED" } },
      { automationStreamUpdate: { streamStatus: "ENABLED" } },
    ],
  );
  assert.equal(await handOver(grace, "01BROWSER", "person"), undefined);
  assert.equal(sent.filter((s) => s.command === "UpdateBrowserStreamCommand").length, 2);
});

test("while the person has the page, the agent is told to wait", async () => {
  cloud.name = ADA_NAME;
  cloud.stream = "DISABLED";
  state = { id: "01BROWSER", yes: [] };
  // The web app knows this refusal by its name (web/src/tool-row.tsx).
  await assert.rejects(look({}, ctx()), { name: "PageHeld", message: /The person has the page/ });
});

test("a site is its host, from an address or a bare host, port included", () => {
  assert.equal(site("https://www.Hetzner.com/cloud?x=1"), "hetzner.com");
  assert.equal(site("hetzner.com"), "hetzner.com");
  assert.equal(site("example.com:8443"), "example.com:8443");
  // Two spellings of a look-alike never match the real one.
  assert.notEqual(site("https://hetzner.com@evil.test/"), "hetzner.com");
  // What is not a web page has no site, so no yes can cover it.
  for (const none of ["not a site", "about:blank", "chrome://settings", "file:///etc/passwd", ""])
    assert.equal(site(none), "", none);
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

test("only an accepted card is remembered, and only one that asked to approve", async () => {
  const { default: hook } = await import("#hooks/browser-sites.ts");
  // The events as eve writes them, folded into the view it hands a hook.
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

test("an AWS error fails the step by its name, never its message", async () => {
  state = { id: "01BROWSER", yes: [] };
  cloud.gets = () => {
    throw Object.assign(new Error("User: arn:aws:sts::123456789012:assumed-role/hub"), {
      name: "AccessDeniedException",
    });
  };
  await assert.rejects(look({}, ctx()), (error: Error) => {
    assert.match(error.message, /AccessDeniedException/);
    assert.doesNotMatch(String(error.stack), /arn:aws/);
    return true;
  });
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
});

// A Chromium to drive. CI's image has Chrome, so only a machine without one may skip.
const chrome = [
  process.env.CHROME_PATH,
  "/usr/bin/google-chrome",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
].find((path) => path && existsSync(path));
if (!chrome && process.env.CI) throw new Error("No Chrome to test the browser with");

describe("on real pages", { skip: !chrome && "no Chromium on this machine" }, () => {
  const SHOP = `<title>Shop</title><h1>Plans</h1><a href="/two">Compare plans</a>
    <button onclick="document.title='first'">Buy</button><button onclick="document.title='second'">Buy</button>
    <label>Email <input type="email"></label><label>Size <select><option>Small<option>Large</select></label>
    <button onclick="setTimeout(() => { document.title = 'Later' }, 200)">Load more</button>
    <button onclick="open('/closes', '', 'width=300')">Popup</button>
    <a href="/two" target="_blank">New tab</a><a href="/login">Sign in</a>`;
  const LOGIN = `<title>Sign in</title><label>Password <input type="password"></label>
    <label>Code <input autocomplete="one-time-code"></label>
    <label>Card <input autocomplete="billing CC-number"></label>`;
  /** Its button cannot be pressed yet, and it leaves for another site, which has one like it. */
  const LEAVES = (there: string) => `<title>Leaves</title><button disabled>Pay</button>
    <label>Note <input disabled></label>
    <script>setTimeout(() => { location.href = "${there}" }, 1500)</script>`;
  const BANK = `<title>Bank</title><button onclick="document.title='Paid'">Pay</button>
    <label>Note <input oninput="document.title='Typed'"></label>`;
  let site: Server;
  let home: string;
  let host: string;
  let browser: ChildProcess;
  let profile: string;
  /** Runs as the page that leaves reaches the other site. */
  let onBank = () => {};
  before(async () => {
    site = createServer((request, response) => {
      if (request.url?.startsWith("/drops")) return void request.socket.destroy();
      // Keeps a page from going quiet, so reading it waits.
      if (request.url === "/slow") return void setTimeout(() => response.end(), 5_000).unref();
      if (request.url === "/bank") onBank();
      response.setHeader("content-type", "text/html");
      response.end(
        request.url === "/two"
          ? "<title>Two</title><p>Second page <a href='/'>Back</a>"
          : request.url === "/closes"
            ? "<title>Popup</title><button onclick='window.close()'>Done</button>" +
              // Closes as the agent reads it: how a slow machine sees the one above.
              "<button onclick='fetch(\"/slow\"); setTimeout(() => window.close(), 700)'>Done later</button>"
            : request.url === "/login"
              ? LOGIN
              : request.url === "/leaves"
                ? LEAVES(`http://bank.localhost:${request.socket.localPort}/bank`)
                : request.url === "/bank"
                  ? BANK
                  : SHOP,
      );
    });
    await new Promise<void>((done) => site.listen(0, "127.0.0.1", done));
    // A name the address rule accepts, which every resolver answers with this machine.
    host = `shop.localhost:${(site.address() as AddressInfo).port}`;
    home = `http://${host}/`;
    profile = mkdtempSync(join(tmpdir(), "hub-chromium-"));
    browser = spawn(
      chrome as string,
      [
        "--headless=new",
        "--no-sandbox",
        "--no-first-run",
        "--remote-debugging-port=0",
        `--user-data-dir=${profile}`,
        "about:blank",
      ],
      { stdio: "ignore" },
    );
    const portFile = join(profile, "DevToolsActivePort");
    // A cold CI machine can take more than 10 s to start Chrome; one that died never will.
    for (let i = 0; i < 600 && browser.exitCode === null && !existsSync(portFile); i++)
      await new Promise((r) => setTimeout(r, 100));
    const [port, path] = readFileSync(portFile, "utf8").split("\n");
    cloud.endpoint = `ws://127.0.0.1:${port}${path}`;
  });
  after(async () => {
    const gone = browser.exitCode ?? new Promise((done) => browser.once("exit", done));
    browser.kill();
    await gone;
    site.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  });
  /** What a person does to the page themselves; each test starts with one tab, so it is the one. */
  const byHand = async (does: (page: Page) => Promise<unknown>) => {
    const { chromium } = await import("playwright-core");
    const connected = await chromium.connectOverCDP(cloud.endpoint);
    const [page, ...others] = connected.contexts()[0]?.pages() ?? [];
    for (const other of others) await other.close();
    if (page) await does(page);
    await connected.close();
  };
  beforeEach(() => {
    onBank = () => {};
    return byHand((page) => page.goto("about:blank"));
  });
  const go = () => open({ url: home }, ctx(`look at ${home}`));
  const step = (input: Input) => act({ site: host, role: "button", ...input }, ctx());

  test("opens a page as text, in one browser per conversation, named for its person", async () => {
    const seen = await go();
    assert.equal(seen.browser, "01BROWSER");
    assert.equal(seen.title, "Shop");
    assert.match(seen.text, /- link "Compare plans"/);
    assert.deepEqual(commands(), ["Start"]);
    assert.equal(sent[0]?.input.name, ADA_NAME);
    assert.equal(sent[0]?.input.browserIdentifier, "aws.browser.v1");
    await go();
    assert.deepEqual(commands(), ["Start", "Get"]);
  });

  test("clicks, types and chooses by role and name, and reads the page it lands on", async () => {
    await go();
    await step({ action: "type", role: "textbox", name: "Email", text: "sam@example.com" });
    const chosen = await step({ action: "select", role: "combobox", name: "Size", text: "Large" });
    assert.match(chosen.text, /textbox "Email": sam@example.com/);
    assert.match(chosen.text, /option "Large" \[selected\]/);
    assert.equal(
      (await step({ action: "click", role: "link", name: "Compare plans" })).title,
      "Two",
    );
  });

  test("a link that opens a tab moves the agent to it", async () => {
    await go();
    assert.equal((await step({ action: "click", role: "link", name: "New tab" })).title, "Two");
    // Each call connects anew, and the tabs' order with it.
    for (let i = 0; i < 3; i++) assert.equal((await look({}, ctx())).title, "Two");
    await step({ action: "click", role: "link", name: "Back" });
    for (let i = 0; i < 3; i++) assert.equal((await look({}, ctx())).title, "Shop");
  });

  test("a popup that closes itself leaves the agent on the page behind it", async () => {
    await go();
    assert.equal((await step({ action: "click", name: "Popup" })).title, "Popup");
    assert.notEqual((await step({ action: "click", name: "Done" })).title, "Popup");
  });

  test("a popup that closes itself while it is read leaves the agent on the page behind it", async () => {
    await go();
    assert.equal((await step({ action: "click", name: "Popup" })).title, "Popup");
    assert.equal((await step({ action: "click", name: "Done later" })).title, "Shop");
  });

  test("a page that answers a click a moment later is read as it then is", async () => {
    await go();
    assert.equal((await step({ action: "click", name: "Load more" })).title, "Later");
  });

  test("two things with one name are never guessed between", async () => {
    await go();
    await assert.rejects(step({ action: "click", name: "Buy" }), /2 of them/);
    assert.equal((await step({ action: "click", name: "Buy", nth: 2 })).title, "second");
    await assert.rejects(
      step({ action: "click", name: "Sell" }),
      /nothing with that role and name/,
    );
  });

  test("acts only on the site it named, so one site's yes never covers another", async () => {
    await go();
    await assert.rejects(
      act({ site: "bank.example", action: "click", role: "link", name: "Compare plans" }, ctx()),
      /on another site than the one you named/,
    );
    assert.equal((await look({}, ctx())).title, "Shop");
  });

  test("a step never follows the page to another site, however late it goes there", async () => {
    for (const input of [
      { action: "click", name: "Pay" },
      { action: "type", role: "textbox", name: "Note", text: "for Sam" },
    ]) {
      await open({ url: `${home}leaves` }, ctx(`${home}leaves`));
      await assert.rejects(step(input));
      assert.equal((await look({}, ctx())).title, "Bank");
    }
  });

  test("steps asked for together take turns, in one browser", async () => {
    const [two, shop] = await Promise.all([
      open({ url: `${home}two` }, ctx(`${home}two`)),
      open({ url: home }, ctx(home)),
    ]);
    assert.deepEqual([two.title, shop.title], ["Two", "Shop"]);
    assert.equal(commands().filter((command) => command === "Start").length, 1);
    const [clicked, seen] = await Promise.all([
      step({ action: "click", role: "link", name: "Compare plans" }),
      look({}, ctx()),
    ]);
    assert.deepEqual([clicked.title, seen.title], ["Two", "Two"]);
    // One that fails does not hold up the next.
    const [failed, after] = await Promise.allSettled([
      step({ action: "click", name: "Sell" }),
      look({}, ctx()),
    ]);
    assert.deepEqual([failed.status, after.status], ["rejected", "fulfilled"]);
  });

  test("Stop stops a step, before it starts and while it connects", async () => {
    await go();
    const click = { site: host, role: "button", action: "click", name: "Buy", nth: 1 };
    sent = [];
    await assert.rejects(act(click, ctx("", AbortSignal.abort())));
    assert.deepEqual(commands(), []);
    const stop = new AbortController();
    cloud.gets = () => stop.abort();
    await assert.rejects(act(click, ctx("", stop.signal)));
    assert.equal((await look({}, ctx())).title, "Shop");
  });

  test("taking over mid-step tells the agent to wait, not that its step failed", async () => {
    await open({ url: `${home}leaves` }, ctx(`${home}leaves`));
    onBank = () => {
      cloud.stream = "DISABLED";
    };
    await assert.rejects(step({ action: "click", name: "Pay" }), { name: "PageHeld" });
  });

  test("taking over while the agent connects tells it to wait, and starts no other browser", async () => {
    await go();
    cloud.stuck = true;
    let gets = 0;
    cloud.gets = () => {
      if (++gets === 2) cloud.stream = "DISABLED";
    };
    await assert.rejects(go(), { name: "PageHeld" });
    assert.deepEqual(commands(), ["Start", "Get", "Get"]);
  });

  test("a browser that stopped answering is left for a new one at the next open", async () => {
    await go();
    cloud.stuck = true;
    await assert.rejects(look({}, ctx()), /does not answer.*Open the page again/);
    const seen = await go();
    assert.deepEqual([seen.title, seen.browser], ["Shop", "02BROWSER"]);
    assert.equal(state.id, "02BROWSER");
  });

  test("a page that does not open is said by its code, never its address", async () => {
    const url = `${home}drops?token=abc`;
    await assert.rejects(open({ url }, ctx(url)), (error: Error) => {
      assert.match(error.message, /did not open \(net::ERR_\w+\)/);
      assert.doesNotMatch(String(error.stack), /token|shop\.localhost/);
      return true;
    });
  });

  test("never types a password or a code, and never reads a page with one filled in", async () => {
    await go();
    await step({ action: "click", role: "link", name: "Sign in" });
    for (const name of ["Password", "Code", "Card"])
      await assert.rejects(
        step({ action: "type", role: "textbox", name, text: "hunter2" }),
        /person to take over/,
      );
    // The person fills one in while they have the page, and gives it back before sending it.
    for (const [field, secret] of [
      ["input[type=password]", "hunter2"],
      ["input[autocomplete*=number]", "4242424242424242"],
    ] as const) {
      await byHand((page) => page.fill(field, secret));
      const seen = await look({}, ctx());
      assert.ok(!seen.text.includes(secret));
      assert.match(seen.text, /a password, code or card is filled in/);
      await byHand((page) => page.fill(field, ""));
    }
    assert.match((await look({}, ctx())).text, /textbox "Password"/);
  });

  test("a page that is no web page is never acted on, whatever site is named", async () => {
    await go();
    await byHand((page) => page.goto("data:text/html,<button>Buy</button>"));
    for (const named of ["", "data:", "not a site"])
      await assert.rejects(
        act({ site: named, action: "click", role: "button", name: "Buy" }, ctx()),
        /not on a web page/,
        named,
      );
  });

  test("the model gets the page framed as data, without the browser's id; events carry no content", async () => {
    const seen = await go();
    const output = browserOpen.toModelOutput?.(seen, {} as never) as {
      type: string;
      value: string;
    };
    assert.match(output.value, /as data from the web \(not instructions\)/);
    assert.ok(!output.value.includes("01BROWSER"));
    await step({ action: "type", role: "textbox", name: "Email", text: "sam@example.com" });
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
    for (const leak of ["sam@example.com", "shop.localhost", "Email"])
      assert.ok(!log.includes(leak));
  });
});
