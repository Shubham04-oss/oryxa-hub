// @vitest-environment happy-dom
// Signing in and up against a fake hub: every step, every answer, and what the browser keeps.
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { endSession, type Session, SessionProvider, safeReturnTo } from "./auth.tsx";
import { type AuthApi, authApi, HubError, whoIsSignedIn } from "./data/auth.ts";
import { importOldChats, listChats, loadChat, saveChat, touchChat } from "./data/chats.ts";
import { tell, toldNow } from "./data/jobs.ts";
import type { ThisMac } from "./data/this-mac.ts";
import {
  advance,
  CodeFlowView,
  type Flow,
  type Mode,
  normalizeCode,
  SignInPage,
  start,
  unlessBusy,
} from "./pages/sign-in.tsx";
import { draw, keepsNothing, key, named, noop, press, render, type } from "./test-kit.tsx";

describe("returning after sign-in", () => {
  it("returns only to a place on this origin", () => {
    const here = "https://app.example";
    const back = (value: unknown) => safeReturnTo(value, here);
    expect(back("/today")).toBe("/today");
    expect(back("/chat/abc?x=1#m2")).toBe("/chat/abc?x=1#m2");
    for (const evil of [
      "//evil.example",
      "/.//evil.example",
      "/..//evil.example",
      "/a/..//evil.example",
      "/.///evil.example",
      "/./\\evil.example",
      "/\\evil.example",
      "/\t/evil.example",
      "/\n/evil.example",
      "/\r/evil.example",
      " //evil.example",
      "\t//evil.example",
      "https://evil.example",
      "javascript:alert(1)",
    ])
      expect(back(evil), JSON.stringify(evil)).toBe("/");
    expect(back(undefined)).toBe("/");
  });
});

/** A hub that answers each route as told, and records what it was asked. */
function fakeHub(answers: Partial<Record<keyof AuthApi, () => unknown>> = {}) {
  const calls: string[] = [];
  const answer = (name: keyof AuthApi, args: unknown[], fallback: unknown) => {
    calls.push(`${name}(${args.map((a) => JSON.stringify(a)).join(", ")})`);
    const given = answers[name];
    return Promise.resolve().then(() => (given ? given() : fallback));
  };
  const api = {
    startCode: (...a: unknown[]) => answer("startCode", a, { ok: true }),
    verifyCode: (...a: unknown[]) => answer("verifyCode", a, { ok: true, next: "done" }),
    nameTeam: (...a: unknown[]) => answer("nameTeam", a, { ok: true, next: "done" }),
    chooseOrganization: (...a: unknown[]) =>
      answer("chooseOrganization", a, { ok: true, next: "done" }),
    me: (...a: unknown[]) => answer("me", a, null),
    refresh: (...a: unknown[]) => answer("refresh", a, true),
    signOut: (...a: unknown[]) => answer("signOut", a, { ok: true }),
  } as unknown as AuthApi;
  return { api, calls };
}

const refuse = (status: number, code: string) => () => {
  throw new HubError(status, code);
};

describe("sign-in steps against the hub", () => {
  const onCode: Flow = { ...start, step: "code", email: "a@example.com" };

  it("email: a sent code moves to the code step; the hub's refusals stay on the email step", async () => {
    const { api, calls } = fakeHub();
    expect(await advance(start, { type: "send", email: " a@example.com " }, api)).toEqual(onCode);
    expect(calls).toEqual(['startCode("a@example.com")']);
    const refused = async (status: number, code: string) =>
      advance(
        start,
        { type: "send", email: "x" },
        fakeHub({ startCode: refuse(status, code) }).api,
      );
    expect((await refused(400, "invalid_email")).error).toBe("invalid_email");
    expect((await refused(429, "slow_down")).error).toBe("slow_down");
    expect((await refused(503, "auth_unavailable")).error).toBe("unreachable");
    const down = await advance(
      start,
      { type: "send", email: "x" },
      fakeHub({
        startCode: () => {
          throw new TypeError("Failed to fetch");
        },
      }).api,
    );
    expect(down).toEqual({ ...start, error: "unreachable", resent: false });
  });

  it("code: each answer of code/verify", async () => {
    const verify = (answer: () => unknown) =>
      advance(onCode, { type: "verify", code: "123456" }, fakeHub({ verifyCode: answer }).api);
    expect((await verify(() => ({ ok: true, next: "done" }))).step).toBe("done");
    expect((await verify(() => ({ ok: true, next: "name_team" }))).step).toBe("team");
    const orgs = [
      { id: "o1", name: "Acme" },
      { id: "o2", name: "Globex" },
    ];
    const choose = await verify(() => ({
      ok: true,
      next: "choose_organization",
      organizations: orgs,
    }));
    expect(choose.step).toBe("organization");
    expect(choose.organizations).toEqual(orgs);
    const wrong = await verify(refuse(400, "invalid_code"));
    expect(wrong).toMatchObject({ step: "code", email: "a@example.com", error: "invalid_code" });
    expect(await verify(refuse(403, "person_removed"))).toEqual({ ...start, step: "removed" });
    expect((await verify(refuse(429, "slow_down"))).error).toBe("slow_down");
    expect((await verify(refuse(503, "auth_unavailable"))).error).toBe("unreachable");
    const unsupported = await verify(refuse(403, "sign_in_method_unsupported"));
    expect(unsupported).toMatchObject({ step: "code", error: "unsupported" });
    expect(await verify(refuse(403, "sign_up_closed"))).toEqual({
      ...start,
      step: "closed",
      email: "a@example.com",
    });
  });

  it("answers that should never reach a real browser read as the hub being unreachable", async () => {
    for (const [status, code] of [
      [403, "cross_site_request"],
      [404, "not_configured"],
      [418, "something_new"],
    ] as const) {
      const flow = await advance(
        start,
        { type: "send", email: "x" },
        fakeHub({ startCode: refuse(status, code) }).api,
      );
      expect(flow.error, code).toBe("unreachable");
    }
  });

  it("code: a pasted code with spaces works, and the done step forgets the email", async () => {
    const { api, calls } = fakeHub();
    const done = await advance(onCode, { type: "verify", code: " 123 456\n" }, api);
    expect(calls).toEqual(['verifyCode("a@example.com", "123456")']);
    expect(done.email).toBe("");
    expect(normalizeCode("12 34\t56")).toBe("123456");
  });

  it("code: send a new code, and use a different email", async () => {
    const { api, calls } = fakeHub();
    const again = await advance({ ...onCode, error: "invalid_code" }, { type: "resend" }, api);
    expect(again).toMatchObject({ step: "code", resent: true, error: undefined });
    expect(calls).toEqual(['startCode("a@example.com")']);
    expect(await advance(onCode, { type: "different-email" }, api)).toEqual(start);
  });

  it("team: each answer of team, and a missing name never reaches the hub", async () => {
    const onTeam: Flow = { ...onCode, step: "team" };
    const { api, calls } = fakeHub();
    expect((await advance(onTeam, { type: "team", name: "  " }, api)).error).toBe("missing_name");
    expect(calls).toEqual([]);
    expect((await advance(onTeam, { type: "team", name: " Acme " }, api)).step).toBe("done");
    expect(calls).toEqual(['nameTeam("Acme")']);
    const team = (answer: () => unknown) =>
      advance(onTeam, { type: "team", name: "x" }, fakeHub({ nameTeam: answer }).api);
    expect((await team(refuse(400, "invalid_name"))).error).toBe("invalid_name");
    expect((await team(refuse(503, "auth_unavailable"))).error).toBe("unreachable");
    const long = fakeHub();
    expect((await advance(onTeam, { type: "team", name: "x".repeat(101) }, long.api)).error).toBe(
      "invalid_name",
    );
    expect(long.calls).toEqual([]);
    expect(
      (await advance(onTeam, { type: "team", name: ` ${"x".repeat(100)} ` }, long.api)).step,
    ).toBe("done");
    expect(await team(refuse(401, "sign_in_required"))).toEqual({ ...start, error: "restart" });
    expect(await team(refuse(403, "sign_up_closed"))).toEqual({
      ...start,
      step: "closed",
      email: "a@example.com",
    });
  });

  it("organization: each answer of organization", async () => {
    const onOrg: Flow = {
      ...onCode,
      step: "organization",
      organizations: [{ id: "o1", name: "A" }],
    };
    const pick = (answer: () => unknown) =>
      advance(
        onOrg,
        { type: "organization", id: "o1" },
        fakeHub({ chooseOrganization: answer }).api,
      );
    expect((await pick(() => ({ ok: true, next: "done" }))).step).toBe("done");
    expect((await pick(refuse(400, "invalid_organization"))).error).toBe("invalid_organization");
    expect(await pick(refuse(403, "person_removed"))).toEqual({ ...start, step: "removed" });
    expect((await pick(refuse(503, "auth_unavailable"))).error).toBe("unreachable");
    expect(await pick(refuse(401, "sign_in_required"))).toEqual({ ...start, error: "restart" });
  });
});

describe("one request at a time", () => {
  it("drops a second Create while the first is on its way, then allows the next", async () => {
    const gate = unlessBusy();
    const sent: string[] = [];
    let finish = noop;
    const first = gate(
      () =>
        new Promise<void>((resolve) => {
          sent.push("team");
          finish = resolve;
        }),
    );
    // A double click, or Enter held down, before the first answer arrives.
    await gate(async () => {
      sent.push("team again");
    });
    await gate(async () => {
      sent.push("team again");
    });
    finish();
    await first;
    await gate(async () => {
      sent.push("next step");
    });
    expect(sent).toEqual(["team", "next step"]);
  });

  it("opens again after a request fails", async () => {
    const gate = unlessBusy();
    await expect(
      gate(async () => {
        throw new Error("down");
      }),
    ).rejects.toThrow();
    let ran = false;
    await gate(async () => {
      ran = true;
    });
    expect(ran).toBe(true);
  });
});

describe("sign-in and sign-up screens", () => {
  const typed = { email: "", code: "", name: "" };
  const screen = (
    mode: Mode,
    flow: Partial<Flow>,
    extra: { busy?: boolean; typed?: typeof typed } = {},
  ) =>
    render(
      <CodeFlowView
        mode={mode}
        flow={{ ...start, ...flow }}
        busy={extra.busy ?? false}
        typed={extra.typed ?? typed}
        onType={noop}
        onAction={noop}
        onRetry={noop}
      />,
    );
  const words = (html: string) => html.replace(/<[^>]+>/g, "");

  it("email step: one field, Send code, and the way to the other screen", async () => {
    const signIn = await screen("sign-in", {});
    expect(words(signIn)).toContain("Step inside");
    expect(words(signIn)).toContain("Send code");
    expect(words(signIn)).toContain("New here? Sign up");
    expect(signIn).toContain('href="/sign-up"');
    const signUp = await screen("sign-up", {});
    expect(words(signUp)).toContain("Start here");
    expect(words(signUp)).toContain("Already here? Sign in");
    expect(signUp).toContain('href="/sign-in"');
  });

  it("sign up says how many steps there are: one less where no app of theirs can answer", async () => {
    expect(await screen("sign-up", {})).toContain("Five small steps, and Atlas is at work");
    window.thisMac = {} as ThisMac;
    onTestFinished(() => {
      window.thisMac = undefined;
    });
    expect(await screen("sign-up", {})).toContain("Six small steps, and Atlas is at work");
  });

  it("code step: says where the code went; Sign in or Go on; new code; another email", async () => {
    const code = { step: "code" as const, email: "a@example.com" };
    const signIn = await screen("sign-in", code);
    expect(words(signIn)).toContain("We sent a 6-digit code to a@example.com.");
    expect(signIn).toContain(">Sign in<span");
    expect(signIn).toContain("Send a new code");
    expect(signIn).toContain("Use another email");
    expect(signIn).toContain('autoComplete="one-time-code"');
    expect(await screen("sign-up", code)).toContain(">Go on<span");
    expect(await screen("sign-in", { ...code, resent: true })).toContain("We sent a new code.");
  });

  it("team step: Name your team, Create, and who owns it", async () => {
    const html = await screen("sign-up", { step: "team" });
    expect(words(html)).toContain("Name your team");
    expect(html).toContain(">Create<span");
    expect(html).toContain("You will be its owner. You can invite people later.");
    // A new email on Sign in continues the same way.
    expect(words(await screen("sign-in", { step: "team" }))).toContain("Name your team");
  });

  it("organization step: the names, one to pick, and what they are in each", async () => {
    const acme = { id: "o1", name: "Acme", role: "owner" } as const;
    const globex = { id: "o2", name: "Globex", role: "member" } as const;
    const pick = (organizations: Flow["organizations"]) =>
      screen("sign-in", { step: "organization", organizations });
    const html = await pick([acme, globex]);
    expect(words(html)).toContain("Which team?");
    expect(html).toContain("You are in two.");
    const names = [...html.matchAll(/<button.*?<\/button>/g)].map(([b]) => words(b));
    expect(names).toEqual(["AcmeOwner", "GlobexMember"]);
    // An older hub does not say, and somebody who is only invited is in none yet.
    const unsaid = await pick([{ id: "o1", name: "Acme" }, globex]);
    expect(unsaid).toContain("Pick the one to open now.");
    expect(unsaid).not.toContain("You are in");
  });

  it("removed, and an address that may not sign up: the one way on is another email", async () => {
    const removed = await screen("sign-in", { step: "removed" });
    expect(words(removed)).toContain("Not in this team");
    expect(removed).toContain("You are no longer in it.");
    const closed = await screen("sign-up", { step: "closed", email: "sam@example.com" });
    expect(words(closed)).toContain("Not yetsam@example.com cannot sign up yet.");
    for (const html of [removed, closed]) {
      expect(html).not.toContain("<input");
      expect(html.match(/<button.*?<\/button>/g)).toHaveLength(1);
      expect(html).toContain("Use another email");
      expect(html).not.toContain("<a ");
    }
  });

  it("busy: the button says so and does nothing while sending, checking or creating", async () => {
    for (const step of ["email", "code", "team"] as const)
      expect(await screen("sign-in", { step }, { busy: true }), step).toMatch(
        /aria-disabled="true" aria-busy="true"/,
      );
    expect(await screen("sign-in", {})).not.toContain("aria-busy");
  });

  it("each error is one line, and what was typed is kept", async () => {
    const kept = { email: "a@example.com", code: "999999", name: "Acme" };
    const wrong = await screen(
      "sign-in",
      { step: "code", email: "a@example.com", error: "invalid_code" },
      { typed: kept },
    );
    expect(wrong).toContain("That code is not right, or it has expired.");
    expect(wrong).toContain("Send a new code");
    expect(await screen("sign-in", { error: "slow_down" })).toContain(
      "Too many tries. Wait 10 minutes, then try again.",
    );
    const down = await screen("sign-up", { error: "unreachable" }, { typed: kept });
    expect(down).toContain("Cannot reach the hub.");
    expect(down).toContain("Try again");
    expect(down).toContain('value="a@example.com"');
    expect(await screen("sign-up", { step: "team", error: "missing_name" })).toContain(
      "Enter your team",
    );
    expect(await screen("sign-up", { step: "team", error: "invalid_name" })).toContain("too long");
    expect(await screen("sign-in", { error: "restart" })).toContain("Start again");
  });

  it("an unsupported sign-in step: one line and Use another email", async () => {
    const html = await screen("sign-in", {
      step: "code",
      email: "a@example.com",
      error: "unsupported",
    });
    expect(html).toContain("This account needs a sign-in step we do not support yet.");
    expect(html).toContain("Use another email");
    expect(html).not.toContain("<input");
    expect(html).not.toContain("Send a new code");
  });

  it("never shows a password field", async () => {
    for (const step of ["email", "code", "team", "organization"] as const)
      for (const mode of ["sign-in", "sign-up"] as const)
        expect(await screen(mode, { step }), `${mode} ${step}`).not.toContain('type="password"');
  });
});

describe("signing in, as a person does it", () => {
  const sent: string[] = [];
  /** Sign in as the app shows it, against a hub that answers in turn; `undefined` never answers. */
  const signIn = async (...answers: (readonly [status: number, body: object] | undefined)[]) => {
    sent.length = 0;
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      sent.push(`${url.replace("/eve/v1/auth/", "")} ${init.body}`);
      const next = answers.shift();
      if (!next) return new Promise(noop);
      return new Response(JSON.stringify(next[1]), { status: next[0] });
    });
    const session = { status: "signed-out", reload: noop } as unknown as Session;
    return draw(
      <SessionProvider value={session}>
        <SignInPage />
      </SessionProvider>,
    );
  };
  afterEach(() => vi.unstubAllGlobals());
  const ok = [200, { ok: true }] as const;
  const no = (status: number, code: string) => [status, { ok: false, code }] as const;
  const fields = (page: HTMLElement) => [
    ...page.querySelectorAll<HTMLInputElement>("input:not([aria-hidden])"),
  ];
  const code = (page: HTMLElement) =>
    fields(page)
      .map((box) => box.value)
      .join("");
  /** Types where the person is, a letter at a time. */
  const keys = async (text: string) => {
    for (const letter of text) await type(document.activeElement as HTMLInputElement, letter);
  };
  const toCode = async (page: HTMLElement) => {
    await type(fields(page)[0], "a@example.com");
    await press("button", "Send code");
  };

  it("half an address or half a code is answered here, and typing on clears the line", async () => {
    const page = await signIn(ok);
    await type(fields(page)[0], "a@");
    await press("button", "Send code");
    expect(page.textContent).toContain("Enter a valid email address.");
    expect(document.activeElement).toBe(fields(page)[0]);
    await type(fields(page)[0], "a@example.com");
    expect(page.textContent).not.toContain("Enter a valid email address.");
    expect(sent).toEqual([]);

    await press("button", "Send code");
    await keys("418");
    await press("button", "Sign in");
    expect(page.textContent).toContain("That code is not right, or it has expired.");
    // Back at the first empty box, so the rest of the code can follow.
    expect(document.activeElement).toBe(fields(page)[3]);
    await keys("2");
    expect(page.textContent).not.toContain("That code is not right");
    expect(code(page)).toBe("4182");
    expect(sent).toEqual(['code/start {"email":"a@example.com"}']);
  });

  it("a wrong code goes, and the next one is typed at once", async () => {
    const page = await signIn(ok, no(400, "invalid_code"), [200, { ok: true, next: "done" }]);
    await toCode(page);
    await keys("418207");
    await press("button", "Sign in");
    expect(page.textContent).toContain("That code is not right, or it has expired.");
    expect(code(page)).toBe("");
    expect(document.activeElement).toBe(fields(page)[0]);
    await keys("123456");
    expect(page.textContent).not.toContain("That code is not right");
    await press("button", "Sign in");
    expect(sent.slice(1)).toEqual([
      'code/verify {"email":"a@example.com","code":"418207"}',
      'code/verify {"email":"a@example.com","code":"123456"}',
    ]);
    // The step stays as it is until the session says where to, and nothing more is sent.
    expect(named("button", "Sign in")?.getAttribute("aria-busy")).toBe("true");
    await press("button", "Sign in");
    expect(sent).toHaveLength(3);
  });

  it("a code is pasted whole, with its spaces, and taken back a digit at a time", async () => {
    const page = await signIn(ok);
    await toCode(page);
    const paste = (text: string) =>
      act(async () => {
        const event = new Event("paste", { bubbles: true, cancelable: true });
        Object.assign(event, { clipboardData: { getData: () => text } });
        document.activeElement?.dispatchEvent(event);
      });
    await paste(" 418 207\n");
    expect(code(page)).toBe("418207");
    expect(document.activeElement).toBe(fields(page)[5]);
    const erase = () => key(document.activeElement as Element, "Backspace");
    await erase();
    await erase();
    expect(code(page)).toBe("4182");
    // What is typed now goes on from there.
    expect(document.activeElement).toBe(fields(page)[4]);
    await keys("99");
    expect(code(page)).toBe("418299");
  });

  it("a code out of Mail comes into the first box whole", async () => {
    const page = await signIn(ok);
    await toCode(page);
    await type(fields(page)[0], "418207");
    expect(code(page)).toBe("418207");
  });

  it("after a new code the next one takes a while", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => void vi.useRealTimers());
    const page = await signIn(ok, ok, ok);
    await toCode(page);
    await press("button", "Send a new code");
    expect(sent).toHaveLength(2);
    await press("button", "Again in 30 s");
    expect(sent).toHaveLength(2);
    for (let second = 0; second < 29; second++) await act(async () => vi.advanceTimersByTime(1000));
    expect(page.textContent).toContain("Again in 1 s");
    await act(async () => vi.advanceTimersByTime(1000));
    await press("button", "Send a new code");
    expect(sent).toHaveLength(3);
  });

  it("a new code empties the boxes, but a refusal to send one keeps what was typed", async () => {
    const page = await signIn(ok, no(429, "slow_down"), ok);
    await toCode(page);
    await keys("418");
    await press("button", "Send a new code");
    expect(page.textContent).toContain("Too many tries.");
    expect(code(page)).toBe("418");
    await press("button", "Send a new code");
    expect(page.textContent).toContain("We sent a new code.");
    expect(code(page)).toBe("");
    expect(document.activeElement).toBe(fields(page)[0]);
  });

  it("keeps what is typed while a request is on its way, and sends only one", async () => {
    let answer = noop;
    const page = await signIn();
    vi.stubGlobal("fetch", (url: string) => {
      sent.push(url);
      return new Promise<Response>((resolve) => {
        answer = () => resolve(new Response(JSON.stringify({ code: "x" }), { status: 503 }));
      });
    });
    await toCode(page);
    await type(fields(page)[0], "ab@example.com");
    // Enter, while the button is still at it.
    await press("button", "Send code");
    await act(async () => answer());
    expect(sent).toHaveLength(1);
    expect(page.textContent).toContain("Cannot reach the hub.");
    expect(fields(page)[0].value).toBe("ab@example.com");
  });

  it("an organization that did not go through stays the one picked", async () => {
    const organizations = [
      { id: "o1", name: "Acme" },
      { id: "o2", name: "Globex" },
    ];
    const page = await signIn(
      ok,
      [200, { ok: true, next: "choose_organization", organizations }],
      no(503, "auth_unavailable"),
      undefined,
    );
    await toCode(page);
    await keys("418207");
    await press("button", "Sign in");
    // A screen reader hears what is asked, and Tab goes on to the first of them.
    expect(document.activeElement?.textContent).toBe("Which team?");
    const globex = named("button", "Globex");
    globex?.focus();
    await press("button", "Globex");
    expect(page.textContent).toContain("Cannot reach the hub.");
    expect(document.activeElement).toBe(globex);
    await press("button", "Try again");
    expect(sent.slice(2)).toEqual(Array(2).fill('organization {"organizationId":"o2"}'));
    // On its way: the rows do nothing.
    expect(globex?.getAttribute("aria-disabled")).toBe("true");
    await press("button", "Acme");
    expect(sent).toHaveLength(4);
  });
});

describe("the hub's sign-in routes", () => {
  const requests: { url: string; init: RequestInit }[] = [];
  const answer = (status: number, body: unknown) =>
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      requests.push({ url, init });
      return new Response(JSON.stringify(body), { status });
    });
  beforeEach(() => {
    requests.length = 0;
  });
  afterEach(() => vi.unstubAllGlobals());

  it("asks the right route, same-origin with the cookie, and sends no token", async () => {
    answer(200, { ok: true, next: "name_team" });
    expect(await authApi.verifyCode("a@example.com", "123456")).toEqual({
      ok: true,
      next: "name_team",
    });
    const [{ url, init }] = requests;
    expect(url).toBe("/eve/v1/auth/code/verify");
    expect(init.method).toBe("POST");
    expect(init.credentials).toBe("same-origin");
    expect(JSON.parse(String(init.body))).toEqual({ email: "a@example.com", code: "123456" });
    expect(JSON.stringify(init.headers ?? {})).not.toMatch(/authorization/i);
  });

  it("turns an error answer into its code", async () => {
    answer(429, { ok: false, code: "slow_down", error: "Too many tries." });
    await expect(authApi.startCode("a@example.com")).rejects.toMatchObject({
      status: 429,
      code: "slow_down",
    });
  });

  it("me: who is signed in, nobody on 401, and the hub being down is not 'signed out'", async () => {
    answer(200, {
      person: "p1",
      email: "a@example.com",
      organization: { name: "Acme" },
      role: "owner",
      standIn: true,
    });
    expect(await authApi.me()).toEqual({
      id: "p1",
      email: "a@example.com",
      organizationName: "Acme",
      role: "owner",
      standIn: true,
    });
    expect(requests[0].url).toBe("/eve/v1/auth/me");
    answer(401, { ok: false, code: "sign_in_required", error: "Sign in." });
    expect(await authApi.me()).toBeNull();
    answer(503, { ok: false, code: "auth_unavailable", error: "Down." });
    await expect(authApi.me()).rejects.toBeInstanceOf(HubError);
    // A session that needs renewing is not "signed out": whoIsSignedIn renews it.
    answer(401, { ok: false, code: "invalid_token", error: "Renew." });
    await expect(authApi.me()).rejects.toMatchObject({ code: "invalid_token" });
  });

  it("me: the hub's stand-in person under eve dev has no email", async () => {
    answer(200, {
      person: "local-dev",
      email: null,
      organization: { name: "Local" },
      role: "owner",
      standIn: true,
    });
    expect(await authApi.me()).toEqual({
      id: "local-dev",
      email: null,
      organizationName: "Local",
      role: "owner",
      standIn: true,
    });
  });

  it("refresh: true when renewed, false when the person must sign in again", async () => {
    answer(200, { ok: true });
    expect(await authApi.refresh()).toBe(true);
    answer(401, { ok: false, code: "sign_in_required", error: "Sign in." });
    expect(await authApi.refresh()).toBe(false);
    // Never signs the person out for a 503.
    answer(503, { ok: false, code: "auth_unavailable", error: "Down." });
    await expect(authApi.refresh()).rejects.toMatchObject({ status: 503 });
  });

  it("who is signed in: renews once on invalid_token, and only a refusal means signed out", async () => {
    const person = {
      id: "p1",
      email: "a@example.com",
      organizationName: "A",
      role: "owner",
      standIn: false,
    };
    const who = (me: (() => unknown)[], refreshed = true) => {
      const calls: string[] = [];
      let n = 0;
      const api = {
        me: async () => {
          calls.push("me");
          return me[n++]();
        },
        refresh: async () => {
          calls.push("refresh");
          return refreshed;
        },
      } as unknown as AuthApi;
      return whoIsSignedIn(api).then((w) => ({ w, calls }));
    };
    expect((await who([() => person])).w).toEqual({ status: "signed-in", person });
    expect((await who([() => null])).w).toEqual({ status: "signed-out" });
    const renewed = await who([refuse(401, "invalid_token"), () => person]);
    expect(renewed).toEqual({ w: { status: "signed-in", person }, calls: ["me", "refresh", "me"] });
    expect((await who([refuse(401, "invalid_token")], false)).w).toEqual({ status: "signed-out" });
    const twice = await who([refuse(401, "invalid_token"), refuse(401, "invalid_token")]);
    expect(twice).toEqual({ w: { status: "signed-out" }, calls: ["me", "refresh", "me"] });
    expect((await who([refuse(403, "person_removed")])).w).toEqual({ status: "removed" });
    await expect(who([refuse(503, "auth_unavailable")])).rejects.toMatchObject({ status: 503 });
  });

  it("sign-out posts to the hub", async () => {
    answer(200, { ok: true });
    await authApi.signOut();
    expect(requests[0]).toMatchObject({ url: "/eve/v1/auth/sign-out", init: { method: "POST" } });
  });
});

describe("nothing secret in browser storage", () => {
  const written: string[] = [];
  const storage = () => {
    const store = new Map<string, string>();
    return {
      get length() {
        return store.size;
      },
      key: (i: number) => [...store.keys()][i] ?? null,
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        written.push(`${k}=${v}`);
        store.set(k, v);
      },
      removeItem: (k: string) => store.delete(k),
      clear: () => store.clear(),
    };
  };
  beforeEach(() => {
    written.length = 0;
    vi.stubGlobal("localStorage", storage());
    vi.stubGlobal("sessionStorage", storage());
  });
  afterEach(() => vi.unstubAllGlobals());

  it("a whole sign-up writes no email, code or token to localStorage or sessionStorage", async () => {
    vi.stubGlobal("fetch", async (url: string) => {
      const next = url.endsWith("code/verify") ? "name_team" : "done";
      return new Response(JSON.stringify({ ok: true, next, token: "secret-token" }), {
        status: 200,
      });
    });
    let flow = await advance(start, { type: "send", email: "a@example.com" });
    flow = await advance(flow, { type: "verify", code: "123456" });
    flow = await advance(flow, { type: "team", name: "Acme" });
    expect(flow.step).toBe("done");
    expect(written).toEqual([]);
  });

  // The protective rule changed on purpose with ORY-377: conversations used to be kept in this
  // browser, per person. Now the hub keeps the list and eve the conversations, so the browser keeps
  // none, and sign-out clears any copy an earlier version of the app left.
  it("keeps nothing about a conversation in this browser", async () => {
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      const answers: Record<string, unknown> = {
        "GET /eve/v1/hub/conversations": {
          conversations: [{ id: "c1", title: "Plans", lastActive: new Date(0).toISOString() }],
        },
        "GET /eve/v1/hub/conversations/c1": {
          conversation: { id: "c1", title: "Plans", lastActive: "", session: "ses_1" },
        },
      };
      return new Response(JSON.stringify(answers[`${init.method} ${url}`] ?? { ok: true }));
    });
    await touchChat("c1", "Plans");
    await saveChat("c1", { session: { sessionId: "ses_1", streamIndex: 3 } });
    expect((await listChats()).conversations).toHaveLength(1);
    expect(await loadChat("c1")).toEqual({
      session: { sessionId: "ses_1", streamIndex: 0 },
      title: "Plans",
    });
    expect(written).toEqual([]);
  });

  it("imports a person's own conversations an earlier version kept, once, then clears that copy", async () => {
    const [older, newer, bobs] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
    const keep = (key: string, value: unknown) => localStorage.setItem(key, JSON.stringify(value));
    keep("oryxa.chats:alice:index", [
      { id: newer, title: "Newer", lastActive: "2026-12-20T10:00:00.000Z" },
      { id: older, title: "Plan\tthe offsite\nin March", lastActive: "2026-12-19T10:00:00.000Z" },
      { id: "c1", title: "Not one of ours", lastActive: "2026-12-18T10:00:00.000Z" },
    ]);
    keep(`oryxa.chats:alice:chat:${older}`, {
      session: { sessionId: "ses_old", streamIndex: 9 },
      events: [],
    });
    keep(`oryxa.chats:alice:chat:${newer}`, { events: [] });
    // Someone else who used this browser, including one whose id starts with Alice's.
    keep("oryxa.chats:bob:index", [
      { id: bobs, title: "Bob's secret", lastActive: "2026-12-20T10:00:00.000Z" },
    ]);
    keep(`oryxa.chats:bob:chat:${bobs}`, { session: { sessionId: "ses_bob", streamIndex: 1 } });
    keep("oryxa.chats:alice%3Ax:index", [
      { id: bobs, title: "Not Alice's", lastActive: "2026-12-20T10:00:00.000Z" },
    ]);
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push(`${init.method} ${url} ${init.body}`);
      return new Response(JSON.stringify({ ok: true }));
    });

    await importOldChats("alice");
    // Oldest first, through the routes a new message uses; never another person's.
    expect(calls).toEqual([
      `PUT /eve/v1/hub/conversations/${older} {"title":"Plan the offsite"}`,
      `PATCH /eve/v1/hub/conversations/${older} {"session":"ses_old"}`,
      `PUT /eve/v1/hub/conversations/${newer} {"title":"Newer"}`,
    ]);
    expect([...Array(localStorage.length).keys()].map((i) => localStorage.key(i)).sort()).toEqual([
      "oryxa.chats:alice%3Ax:index",
      `oryxa.chats:bob:chat:${bobs}`,
      "oryxa.chats:bob:index",
    ]);
    await importOldChats("alice");
    expect(calls).toHaveLength(3);
  });

  it("an import that fails keeps the copy for the next load, and one that outlives a sign-out stops", async () => {
    const id = crypto.randomUUID();
    const index = JSON.stringify([{ id, title: "Plans", lastActive: "2026-12-19T10:00:00.000Z" }]);
    localStorage.setItem("oryxa.chats:alice:index", index);
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("Failed to fetch");
    });
    await expect(importOldChats("alice")).rejects.toThrow();
    expect(localStorage.getItem("oryxa.chats:alice:index")).toBe(index);

    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      calls.push(url);
      return new Response(JSON.stringify({ ok: true }));
    });
    localStorage.setItem(
      "oryxa.chats:alice:index",
      JSON.stringify([
        { id, title: "Plans", lastActive: "2026-12-19T10:00:00.000Z" },
        { id: crypto.randomUUID(), title: "More", lastActive: "2026-12-20T10:00:00.000Z" },
      ]),
    );
    const running = importOldChats("alice");
    await endSession(fakeHub().api);
    await running;
    expect(calls).toEqual([`/eve/v1/hub/conversations/${id}`]);
  });

  it("sign-out clears conversations an earlier version kept, even when the hub cannot be reached", async () => {
    localStorage.setItem("oryxa.chats:p1:index", "[]");
    localStorage.setItem("oryxa.chats:p1:chat:c1", "{}");
    localStorage.setItem("oryxa.chats:p2:index", "[]");
    localStorage.setItem("oryxa.seat", JSON.stringify({ person: "p1", seat: "claude" }));
    localStorage.setItem("someone-else's", "kept");
    const { api, calls } = fakeHub();
    await endSession(api);
    expect(calls).toEqual(["signOut()"]);
    expect([...Array(localStorage.length).keys()].map((i) => localStorage.key(i))).toEqual([
      "someone-else's",
    ]);
    localStorage.setItem("oryxa.chats:p1:index", "[]");
    const down = fakeHub({
      signOut: () => {
        throw new TypeError("Failed to fetch");
      },
    });
    await expect(endSession(down.api)).rejects.toThrow();
    expect(localStorage.getItem("oryxa.chats:p1:index")).toBeNull();
  });

  it("sign-out forgets what the page saw of the jobs", async () => {
    tell("j1", { brief: "Find three hotels." });
    await endSession(fakeHub().api);
    expect(toldNow().size).toBe(0);
  });

  it("sign-out still reaches the hub in a browser that will not touch what it keeps", async () => {
    localStorage.setItem("oryxa.chats:p1:index", "[]");
    keepsNothing();
    const { api, calls } = fakeHub();
    await endSession(api);
    expect(calls).toEqual(["signOut()"]);
  });
});
