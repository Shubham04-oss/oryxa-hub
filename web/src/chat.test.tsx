// The conversation in each of its states, the agent's Markdown, and what each hub answer means.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AgentText } from "./markdown.tsx";
import { ChatView, classify, retryOnExpired, WaitingLine } from "./pages/chat.tsx";
import { noop, render } from "./test-kit.tsx";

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
    expect(md("```js\nconst a = 1;\nconst")).toContain("const a = 1;");
    expect(md("| a | b |\n| - |")).toBeTruthy();
    expect(md("[half a link](https://exa")).toContain("half a link");
  });
});

describe("chat", () => {
  const chat = (props: Partial<Parameters<typeof ChatView>[0]>) =>
    render(
      <ChatView
        messages={[]}
        working={false}
        canStop={false}
        resuming={false}
        prompts={[]}
        answers={{}}
        draft=""
        onDraft={noop}
        files={[]}
        onFiles={noop}
        onSend={noop}
        onRetry={noop}
        onStop={noop}
        onSignOut={noop}
        onNew={noop}
        onAnswer={noop}
        {...props}
      />,
    );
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

  it("starts empty with the typing box ready", async () => {
    const html = await chat({});
    expect(html).toContain("No messages yet.");
    expect(html).toContain("<textarea");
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
      ] as unknown as Parameters<typeof ChatView>[0]["prompts"],
    });
    expect(html).toContain('<p class="approval-what">Use hetzner.com for you?</p>');
    expect(html).toContain("First: click “Compare plans”.");
  });

  it("streams with the tool row showing and Stop available while working", async () => {
    const html = await chat({ messages: [sent, reply], working: true, canStop: true });
    expect(html).toContain("Hello");
    expect(html).toContain("Here it is.");
    expect(html).toContain('class="tool-row"');
    expect(html).toContain("Reading a page");
    expect(html).not.toContain("<details>");
    expect(html).toContain("Stop");
  });

  it("keeps the tool row once the reply is done", async () => {
    const html = await chat({ messages: [sent, reply] });
    expect(html).toContain('class="tool-row"');
    expect(html).not.toContain("Stop");
  });

  it("says Working only until a call's own words take over", async () => {
    expect(await chat({ messages: [sent], working: true })).toContain('data-text="Working"');
    const reading = {
      id: "m3",
      role: "assistant",
      parts: [{ ...reply.parts[0], label: "Reading ovhcloud.com", state: "running" }],
    } as const;
    const html = await chat({ messages: [sent, reading], working: true });
    expect(html).toContain('data-text="Reading ovhcloud.com"');
    expect(html).not.toContain('data-text="Working"');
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
    expect(html).toContain('data-text="Reading ovhcloud.com"');
    expect(html).not.toContain("Stopped");
    // The same call after its turn ended for good was stopped.
    expect(await chat({ messages: [sent, reading, steer] })).toContain("Stopped");
  });

  it("places an approval card in the conversation, under the row of the call it is about", async () => {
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
    const prompt = {
      interactionId: "q4",
      turnId: "t1",
      stepIndex: 0,
      status: "open",
      request: { kind: "approval", prompt: "Change your profile? Name: Shubham." },
      call: { callId: "c4", name: "change_profile", input: {} },
    } as const;
    const html = await chat({ messages: [sent, asking], prompts: [prompt], working: true });
    const card = html.indexOf("Change your profile? Name: Shubham.");
    expect(card).toBeGreaterThan(html.indexOf("Waiting for your yes"));
    expect(card).toBeLessThan(html.indexOf('class="chat-foot"'));
    expect(html).not.toContain('data-text="Working"');
    // Marked, so the thread can tell when it scrolls out of view.
    expect(html).toContain('data-interaction="q4"');
  });

  it("says a card waits out of view in one quiet line, with Show", async () => {
    const html = await render(<WaitingLine what="Change your profile?" onShow={noop} />);
    expect(html).toContain("Waiting for your yes: Change your profile?");
    expect(html).toContain(">Show</button>");
    expect(html).toContain('class="dot"');
    // Quiet: no gold card around it.
    expect(html).not.toContain("approval");
  });

  it("shows an approval as a card with its buttons, and keeps the box usable", async () => {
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
    // About no call in the conversation, so it waits above the typing box, as before.
    expect(html.indexOf("Post the update to #team")).toBeGreaterThan(
      html.indexOf('class="chat-foot"'),
    );
    expect(html).toContain("Approve");
    expect(html).toContain("Deny");
    expect(html).not.toMatch(/<textarea[^>]*disabled/);
    expect(await chat({ prompts: [prompt], answers: { q1: "sending" } })).toContain(
      "Sending your answer",
    );
  });

  it("shows the agent's change in full before Approve, and says when an answer did not go through", async () => {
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
      call: { callId: "c2", name: "change_profile", input: { timeZone: "Asia/Kolkata" } },
    } as const;
    const html = await chat({ prompts: [prompt] });
    expect(html.indexOf("Time zone: Asia/Kolkata; Work ends: cleared.")).toBeLessThan(
      html.indexOf("Approve"),
    );
    expect(html).toContain("Action: change_profile");
    expect(html).toContain("Needs you");
    const failed = await chat({ prompts: [prompt], answers: { q2: "failed" } });
    expect(failed).toContain("Your answer did not go through. Try again.");
    // The buttons stay, so the person can answer again.
    expect(failed).toContain("Approve");
  });

  it("renders each failure", async () => {
    expect(await chat({ failure: "failed" })).toContain("Try again");
    expect(await chat({ failure: "stranded" })).toContain(
      "This conversation can&#x27;t continue after an update.",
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

  it("403 person_removed: Not available, and only Sign out", async () => {
    const html = await chat({ failure: "removed", messages: [sent] });
    expect(html).toContain("Not available.");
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

  it("disables sending while it catches up after a reload", async () => {
    expect(await chat({ resuming: true })).toMatch(/<textarea[^>]*disabled/);
  });

  it("classifies failures", async () => {
    const { ClientError } = await import("eve/client");
    const stranded = new ClientError(409, JSON.stringify({ code: "session_stranded" }));
    expect(classify(stranded)).toBe("stranded");
    expect(classify(new ClientError(500, "{}"))).toBe("failed");
    expect(classify(new TypeError("Failed to fetch"))).toBe("unreachable");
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
