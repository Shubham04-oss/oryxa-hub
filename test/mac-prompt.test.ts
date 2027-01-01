import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { capabilitiesText } from "#lib/about.ts";
import {
  deliver,
  deliverPromptClosed,
  lookupPromptClosed,
  MAC_PROMPT_TOOL,
  type MacStatus,
  openLink,
  promptClosedBody,
  registerPrompt,
  turnOver,
  type Up,
  unregisterPrompt,
  upBody,
} from "#lib/mac-link.ts";
import { askedIn, macModel, textIn, withoutMacSteps } from "#lib/mac-model.ts";
import {
  decodeMacPromptAnswer,
  describeMacPrompt,
  encodeMacPromptAnswer,
  MAC_PROMPT_WIRE_TAG,
  type MacPrompt,
  macPromptSchema,
  macPromptToken,
  macStatusSchema,
  parseMacPromptAnswer,
  summarizeMacPromptAnswer,
  withTickets,
} from "#lib/mac-prompt-schema.ts";

const KEY = "a".repeat(64);
const OTHER_KEY = "b".repeat(64);
const person = (id: string) => ({ orgId: "org_test", personId: id });
const settle = () => new Promise((resolve) => setImmediate(resolve));

function macOn(stream: ReadableStream<Uint8Array>) {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  const asked: unknown[] = [];
  let rest = "";
  const reading = (async () => {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      rest += decoder.decode(value, { stream: true });
      const blocks = rest.split("\n\n");
      rest = blocks.pop() ?? "";
      for (const block of blocks) {
        const line = block.split("\n").find((l) => l.startsWith("data: "));
        if (line) asked.push(JSON.parse(line.slice(6)));
      }
    }
  })().catch(() => undefined);
  return {
    asked: () => asked,
    leave: async () => {
      await reader.cancel();
      await reading;
    },
  };
}

describe("mac-prompt schemas and pure helpers", () => {
  const questionPrompt: MacPrompt = {
    kind: "question",
    questions: [
      {
        question: "Which database?",
        header: "DB",
        options: [{ label: "Postgres", description: "SQL", preview: "SELECT 1" }],
        many: false,
      },
    ],
    previewFormat: "markdown",
    tracksUnanswered: true,
  };

  test("validates all 4 prompt kinds, status kinds, promptClosedBody, and upBody", () => {
    const prompts: MacPrompt[] = [
      questionPrompt,
      {
        kind: "plan",
        plan: "1. Edit\n2. Test",
        allowedPrompts: [{ tool: "Bash", prompt: "test" }],
      },
      {
        kind: "elicitation",
        serverName: "github",
        message: "Token?",
        mode: "form",
        requestedSchema: { type: "object", properties: { token: { type: "string" } } },
      },
      {
        kind: "dialog",
        dialogKind: "refusal_fallback_prompt",
        title: "Retry?",
        message: "Refused",
        payload: { fallback_model: "sonnet" },
        options: [{ id: "retry", label: "Retry" }],
      },
    ];
    for (const p of prompts) {
      assert.equal(macPromptSchema.safeParse(p).success, true, p.kind);
    }
    const statuses: MacStatus[] = [
      { kind: "waiting_on_mac", what: "Run this?", tool: "Bash" },
      { kind: "compacting" },
      { kind: "retrying", attempt: 1, maxRetries: 4, delayMs: 1000 },
      { kind: "tool_progress", step: "s1", tool: "Bash", elapsedSeconds: 8 },
      { kind: "rate_limit_warning", resetsAt: "2026-12-22T15:00:00.000Z" },
      { kind: "permission_denied", tool: "Bash", reason: "Blocked" },
      { kind: "notice", level: "warning", text: "Heads up" },
      { kind: "mode", permissionMode: "acceptEdits" },
      { kind: "tasks", tasks: [{ id: "t1", description: "Tests", status: "running" }] },
      { kind: "clear" },
    ];
    for (const s of statuses) {
      assert.equal(macStatusSchema.safeParse(s).success, true, s.kind);
    }
    assert.equal(promptClosedBody.safeParse({ call: "c1", reason: "completed" }).success, true);
    assert.equal(promptClosedBody.safeParse({ call: "c1", reason: "other" }).success, false);
    assert.equal(
      upBody.safeParse({
        events: [
          { turn: "ses_1.turn_0", at: 1, n: 1, type: "status", status: { kind: "compacting" } },
          {
            turn: "ses_1.turn_0",
            at: 1,
            n: 2,
            type: "prompt",
            call: "p1",
            text: "Which?",
            prompt: questionPrompt,
          },
        ],
      }).success,
      true,
    );
  });

  test("a preview that is a ticket becomes one, and any other stays a preview", () => {
    const ticket = {
      over: "Friday, 1 January",
      big: "08:10",
      under: "Mumbai 11:20",
      price: "₹1,240",
    };
    const block = (value: unknown, fence = "```", language = "ticket") =>
      `${fence}${language}\n${JSON.stringify(value)}\n${fence}`;
    const from = (preview?: string): unknown => {
      const options = [{ label: "08:10", description: "Direct", ...(preview && { preview }) }];
      const asked = withTickets({
        ...{ kind: "question", questions: [{ question: "Which?", options, many: false }] },
      });
      assert.ok(macPromptSchema.safeParse(asked).success, "a call that eve takes");
      return asked.kind === "question" && asked.questions[0]?.options[0];
    };
    const option = { label: "08:10", description: "Direct" };
    for (const one of [
      block(ticket),
      `\n${block(ticket, "~~~~")}\n`,
      block(ticket, "```", "Ticket"),
    ])
      assert.deepEqual(from(one), { ...option, ticket });
    for (const other of [
      "```sql\nselect 1\n```",
      `Leaves early\n${block(ticket)}`,
      block({ over: "Friday" }),
      block({ ...ticket, big: "x".repeat(25) }),
      block({ ...ticket, big: "08:10\n09:35" }),
      block({ ...ticket, class: "2A" }),
      "```ticket\n{\n```",
    ])
      assert.deepEqual(from(other), { ...option, preview: other }, other);
    assert.deepEqual(from(), option);
    const plan: MacPrompt = { kind: "plan", plan: block(ticket) };
    assert.equal(withTickets(plan), plan);
    // As Claude is told to write it.
    const none = { tools: [], connected: [], connectable: [] };
    const told = capabilitiesText({ ...none, isClaude: true, draws: ["ticket"] });
    const example = JSON.parse(/^- Tickets: .*?`(\{.*\})`/m.exec(told)?.[1] ?? "");
    assert.equal(Object.keys(example).length, 6);
    assert.deepEqual(from(block(example)), { ...option, ticket: example });
    const others = capabilitiesText({ ...none, draws: ["ticket"] });
    assert.doesNotMatch(others, /AskUserQuestion/);

    // A picture is a file on the cloud computer. With any other it is the same ticket without one.
    const picture = { path: "/workspace/rooms/deskhouse.PNG", alt: "A long table for six" };
    assert.deepEqual(from(block({ ...ticket, picture })), {
      ...option,
      ticket: { ...ticket, picture },
    });
    for (const wrong of [
      ...[
        "https://evil.test/a.png",
        "//evil.test/a.png",
        "data:image/png;base64,AA",
        "rooms/a.png",
      ],
      ...["/Users/ada/a.png", "/workspace/plan.svg", "/workspace/a\n.png", "/workspace/plan"],
    ].map((path) => ({ ...picture, path })))
      assert.deepEqual(
        from(block({ ...ticket, picture: wrong })),
        { ...option, ticket },
        wrong.path,
      );
    for (const wrong of [{ path: picture.path }, { ...picture, url: "x" }, picture.path])
      assert.deepEqual(from(block({ ...ticket, picture: wrong })), { ...option, ticket });
    // Only Claude at work on the cloud computer is told of it, as the hub sees no file of the Mac's own.
    const toldOf = (onMac: boolean, isClaude = true) =>
      capabilitiesText({ ...none, tools: ["bash"], isClaude, onMac, draws: ["ticket"] });
    const shown =
      /^- A picture on a ticket: .*?`"picture":(\{.*?\})`/m.exec(toldOf(false))?.[1] ?? "";
    assert.deepEqual(from(block({ ...ticket, picture: JSON.parse(shown) })), {
      ...option,
      ticket: { ...ticket, picture: JSON.parse(shown) },
    });
    for (const text of [toldOf(true), toldOf(false, false)])
      assert.doesNotMatch(text, /A picture on a ticket/);
  });

  test("parseMacPromptAnswer handles structured JSON, server-side preview fill-in, strict validation, and safe fallbacks", () => {
    // Question: structured JSON (no preview echoed by client — reconstructed server-side!)
    const wireQ = encodeMacPromptAnswer({
      [MAC_PROMPT_WIRE_TAG]: 1,
      kind: "question",
      answers: { "Which database?": "Postgres" },
    });
    assert.deepEqual(parseMacPromptAnswer(questionPrompt, { text: wireQ }), {
      kind: "question",
      status: "answered",
      answers: { "Which database?": "Postgres" },
      annotations: { "Which database?": { preview: "SELECT 1" } },
    });
    // Question: skipped
    assert.deepEqual(
      parseMacPromptAnswer(questionPrompt, {
        text: encodeMacPromptAnswer({ [MAC_PROMPT_WIRE_TAG]: 1, kind: "question", skipped: true }),
      }),
      { kind: "question", status: "skipped" },
    );
    // Question: optionId fallback (Slack) also reconstructs preview
    assert.deepEqual(parseMacPromptAnswer(questionPrompt, { optionId: "opt_0" }), {
      kind: "question",
      status: "answered",
      answers: { "Which database?": "Postgres" },
      annotations: { "Which database?": { preview: "SELECT 1" } },
    });
    // Question: plain text starting with "{" is not crashed on
    assert.equal(decodeMacPromptAnswer("{not json"), undefined);
    assert.deepEqual(parseMacPromptAnswer(questionPrompt, { text: "{custom answer" }), {
      kind: "question",
      status: "answered",
      answers: { "Which database?": "{custom answer" },
      text: "{custom answer",
    });

    // Strict validation rejects remote permission escalation & malformed wire payloads!
    assert.equal(
      decodeMacPromptAnswer(
        JSON.stringify({
          [MAC_PROMPT_WIRE_TAG]: 1,
          kind: "plan",
          decision: "approve",
          mode: "auto",
        }),
      ),
      undefined,
    );
    assert.equal(
      decodeMacPromptAnswer(
        JSON.stringify({
          [MAC_PROMPT_WIRE_TAG]: 1,
          kind: "plan",
          decision: "approve",
          mode: "bypassPermissions",
        }),
      ),
      undefined,
    );
    assert.equal(
      decodeMacPromptAnswer(
        JSON.stringify({
          [MAC_PROMPT_WIRE_TAG]: 1,
          kind: "plan",
          decision: "reject",
          feedback: 12345,
        }),
      ),
      undefined,
    );
    assert.equal(
      decodeMacPromptAnswer(
        JSON.stringify({
          [MAC_PROMPT_WIRE_TAG]: 1,
          kind: "dialog",
          behavior: "completed",
          optionId: "retry",
          result: { injected: true },
        }),
      ),
      undefined,
    );
    assert.equal(
      decodeMacPromptAnswer(
        JSON.stringify({
          [MAC_PROMPT_WIRE_TAG]: 1,
          kind: "elicitation",
          action: "accept",
          content: "not-a-record",
        }),
      ),
      undefined,
    );

    // Plan: approve, ask, reject with feedback, plain-text fallback
    const planPrompt: MacPrompt = { kind: "plan", plan: "Do X" };
    assert.deepEqual(
      parseMacPromptAnswer(planPrompt, {
        text: encodeMacPromptAnswer({
          [MAC_PROMPT_WIRE_TAG]: 1,
          kind: "plan",
          decision: "approve",
          mode: "default",
        }),
      }),
      { kind: "plan", status: "approved", mode: "default" },
    );
    assert.deepEqual(
      parseMacPromptAnswer(planPrompt, {
        text: encodeMacPromptAnswer({
          [MAC_PROMPT_WIRE_TAG]: 1,
          kind: "plan",
          decision: "reject",
          feedback: "Add tests",
        }),
      }),
      { kind: "plan", status: "rejected", feedback: "Add tests" },
    );
    assert.deepEqual(parseMacPromptAnswer(planPrompt, { text: "Looks good" }), {
      kind: "plan",
      status: "approved",
      mode: "acceptEdits",
    });

    // Elicitation: form accept, decline, and freeform text NEVER accepts
    const formPrompt: MacPrompt = {
      kind: "elicitation",
      serverName: "gh",
      message: "Key",
      mode: "form",
    };
    assert.deepEqual(
      parseMacPromptAnswer(formPrompt, {
        text: encodeMacPromptAnswer({
          [MAC_PROMPT_WIRE_TAG]: 1,
          kind: "elicitation",
          action: "accept",
          content: { token: "abc" },
        }),
      }),
      { kind: "elicitation", action: "accept", content: { token: "abc" } },
    );
    assert.deepEqual(parseMacPromptAnswer(formPrompt, { optionId: "decline" }), {
      kind: "elicitation",
      action: "decline",
    });
    assert.deepEqual(parseMacPromptAnswer(formPrompt, { text: "what is this for?" }), {
      kind: "elicitation",
      action: "decline",
    });

    // Dialog: completed only for declared optionId, unknown optionId cancels
    const dialogPrompt: MacPrompt = {
      kind: "dialog",
      dialogKind: "refusal_fallback_prompt",
      title: "Retry?",
      message: "Refused",
      payload: {},
      options: [{ id: "retry", label: "Retry" }],
    };
    assert.deepEqual(parseMacPromptAnswer(dialogPrompt, { optionId: "retry" }), {
      kind: "dialog",
      behavior: "completed",
      result: { action: "retry" },
    });
    assert.deepEqual(
      parseMacPromptAnswer(dialogPrompt, {
        text: encodeMacPromptAnswer({
          [MAC_PROMPT_WIRE_TAG]: 1,
          kind: "dialog",
          behavior: "completed",
          optionId: "unknown_id",
        }),
      }),
      { kind: "dialog", behavior: "cancelled" },
    );
    assert.deepEqual(parseMacPromptAnswer(dialogPrompt, { optionId: "cancel" }), {
      kind: "dialog",
      behavior: "cancelled",
    });
  });

  test("describeMacPrompt always allows freeform and summarizeMacPromptAnswer is human-readable and surrogate-safe", () => {
    const desc = describeMacPrompt(questionPrompt, "Which database?");
    assert.equal(desc.allowFreeform, true);
    assert.equal(desc.display, "select");
    const wire = encodeMacPromptAnswer({
      [MAC_PROMPT_WIRE_TAG]: 1,
      kind: "question",
      answers: { "Which database?": "Postgres" },
    });
    assert.equal(summarizeMacPromptAnswer(wire), "Postgres");
    assert.equal(
      summarizeMacPromptAnswer(
        encodeMacPromptAnswer({
          [MAC_PROMPT_WIRE_TAG]: 1,
          kind: "dialog",
          behavior: "completed",
          optionId: "sticky",
          optionLabel: "Switch to sonnet",
        }),
      ),
      "Switch to sonnet",
    );
    // Split emoji at char 200 never leaves a trailing lone high surrogate for Postgres.
    const emojiText = `${"a".repeat(199)}😀tail`;
    const summarized = summarizeMacPromptAnswer(emojiText);
    assert.equal(summarized, "a".repeat(199));
    assert.equal(
      summarizeMacPromptAnswer(
        encodeMacPromptAnswer({
          [MAC_PROMPT_WIRE_TAG]: 1,
          kind: "plan",
          decision: "reject",
          feedback: "Too risky",
        }),
      ),
      "Requested changes: Too risky",
    );
    assert.equal(
      summarizeMacPromptAnswer(
        encodeMacPromptAnswer({
          [MAC_PROMPT_WIRE_TAG]: 1,
          kind: "elicitation",
          action: "accept",
          content: { secret: "xyz" },
        }),
      ),
      "Submitted",
    );
  });
});

describe("prompt cancellation isolation and macModel live prompt / status streaming", () => {
  test("lookupPromptClosed and deliverPromptClosed enforce owner/macKey isolation and delete only on clear()", async () => {
    const ada = person("ada_prompt_1");
    const grace = person("grace_prompt_1");
    const adaMac = macOn(openLink(ada, KEY));
    const graceMac = macOn(openLink(grace, OTHER_KEY));

    // Same call id across two tenants never collides.
    registerPrompt(ada, "ses_1", "ses_1.turn_0", "call_same");
    registerPrompt(grace, "ses_2", "ses_2.turn_0", "call_same");

    // lookupPromptClosed retains entry until clear() is explicitly called (for retry safety).
    const peek = lookupPromptClosed(ada, KEY, { call: "call_same", reason: "completed" });
    assert.ok(peek && typeof peek === "object");
    assert.equal(peek.token, macPromptToken("ses_1", "call_same"));
    assert.ok(lookupPromptClosed(ada, KEY, { call: "call_same", reason: "completed" }));
    peek.clear();
    assert.equal(lookupPromptClosed(ada, KEY, { call: "call_same", reason: "completed" }), null);

    // Grace's prompt with the same id is completely unaffected!
    assert.deepEqual(
      deliverPromptClosed(grace, OTHER_KEY, { call: "call_same", reason: "completed" }),
      { token: macPromptToken("ses_2", "call_same") },
    );

    // Wrong key is rejected (not on line).
    registerPrompt(ada, "ses_1", "ses_1.turn_0", "call_1");
    assert.equal(
      deliverPromptClosed(ada, OTHER_KEY, { call: "call_1", reason: "cancelled" }),
      false,
    );
    assert.equal(
      deliverPromptClosed(grace, OTHER_KEY, { call: "call_1", reason: "cancelled" }),
      null,
    );

    // unregisterPrompt and turnOver clean up registered prompts.
    unregisterPrompt(ada, "call_1");
    assert.equal(deliverPromptClosed(ada, KEY, { call: "call_1", reason: "cancelled" }), null);

    // Clean up lines.
    turnOver(ada, "ses_1.turn_0");
    await adaMac.leave();
    await graceMac.leave();
  });

  test("macModel emits mac_prompt tool-call, forwards status, clears on end, and formats failure reasons", async () => {
    const ada = { orgId: "org_test", personId: "ada_model_1", role: "member" as const };
    const mac = macOn(openLink(ada, KEY, undefined, true, true, true));
    const statuses: (MacStatus | null)[] = [];
    const { model } = macModel(
      {
        person: ada,
        agent: null,
        sharedChat: null,
        app: "claude",
        session: "ses_m1",
        turn: "turn_0",
        cloud: false,
        browses: true,
        alone: false,
        tells: false,
      },
      (_session, s) => statuses.push(s),
    );

    const partsOf = async (stream: ReadableStream<unknown>) => {
      const out: unknown[] = [];
      for await (const part of stream) out.push(part);
      return out;
    };

    const continuation = (callId: string) => [
      { role: "user" as const, content: [{ type: "text" as const, text: "Hi" }] },
      {
        role: "assistant" as const,
        content: [
          {
            type: "tool-call" as const,
            toolCallId: `tc_${callId}`,
            toolName: "change_profile",
            input: {},
            providerOptions: { mac: { call: callId } },
          },
        ],
      },
      {
        role: "tool" as const,
        content: [
          {
            type: "tool-result" as const,
            toolCallId: `tc_${callId}`,
            toolName: "change_profile",
            output: { type: "json" as const, value: { ok: true } },
          },
        ],
      },
    ];

    // Turn 1: status -> prompt -> finishes with "tool-calls" (also verifies unregisterPrompt on prev call)
    registerPrompt(ada, "ses_m1", "ses_m1.turn_0", "prev_call");
    const step1 = partsOf(
      (
        await model.doStream({
          prompt: continuation("prev_call"),
          tools: [{ type: "function", name: MAC_PROMPT_TOOL, inputSchema: {} }],
        })
      ).stream,
    );
    await settle();
    assert.equal(deliverPromptClosed(ada, KEY, { call: "prev_call", reason: "cancelled" }), null);
    const promptPayload: MacPrompt = {
      kind: "plan",
      plan: "1. Do X",
    };
    deliver(ada, KEY, [
      { turn: "ses_m1.turn_0", at: 2, n: 1, type: "status", status: { kind: "compacting" } },
      {
        turn: "ses_m1.turn_0",
        at: 2,
        n: 2,
        type: "prompt",
        call: "p_plan_1",
        text: "Approve?",
        prompt: promptPayload,
      },
    ]);
    const parts1 = (await step1) as {
      type: string;
      toolName?: string;
      finishReason?: { unified: string };
    }[];
    const toolCall = parts1.find((p) => p.type === "tool-call");
    assert.ok(toolCall && toolCall.toolName === MAC_PROMPT_TOOL);
    assert.equal(parts1.at(-1)?.finishReason?.unified, "tool-calls");
    assert.deepEqual(statuses, [{ kind: "compacting" }, null]);

    // Prompt was registered for cancellation!
    assert.deepEqual(deliverPromptClosed(ada, KEY, { call: "p_plan_1", reason: "cancelled" }), {
      token: macPromptToken("ses_m1", "p_plan_1"),
    });

    // Failure reason formatting in lastWords
    statuses.length = 0;
    const { model: model2 } = macModel(
      {
        person: ada,
        agent: null,
        sharedChat: null,
        app: "claude",
        session: "ses_m2",
        turn: "turn_0",
        cloud: false,
        browses: true,
        alone: false,
        tells: false,
      },
      (_session, s) => statuses.push(s),
    );
    const step2 = partsOf(
      (
        await model2.doStream({
          prompt: continuation("prev_call_2"),
        })
      ).stream,
    );
    await settle();
    deliver(ada, KEY, [
      {
        turn: "ses_m2.turn_0",
        at: 2,
        n: 1,
        type: "end",
        end: "failed",
        reason: "consumer_terms_accept_on_web",
        detail: "https://claude.ai/terms",
      } as Up,
    ]);
    const parts2 = (await step2) as { type: string; delta?: string }[];
    const replyText = parts2
      .filter((p) => p.type === "text-delta")
      .map((p) => p.delta)
      .join("");
    assert.match(replyText, /accept Anthropic’s updated terms at https:\/\/claude\.ai\/terms/);

    await mac.leave();
  });

  test("withoutMacSteps preserves mac_prompt Q&A and plan decisions as readable text for the cloud model", () => {
    const prompt = [
      { role: "user" as const, content: [{ type: "text" as const, text: "Build it" }] },
      {
        role: "assistant" as const,
        content: [
          {
            type: "tool-call" as const,
            toolCallId: "tc1",
            toolName: MAC_PROMPT_TOOL,
            input: {
              call: "p1",
              text: "Which DB?\n- Postgres",
              prompt: { kind: "question", questions: [] },
            },
          },
        ],
      },
      {
        role: "tool" as const,
        content: [
          {
            type: "tool-result" as const,
            toolCallId: "tc1",
            toolName: MAC_PROMPT_TOOL,
            output: {
              type: "json" as const,
              value: { kind: "question", status: "answered", answers: { "Which DB?": "Postgres" } },
            },
          },
        ],
      },
      { role: "user" as const, content: [{ type: "text" as const, text: "Continue on cloud" }] },
    ];
    const cleaned = withoutMacSteps(prompt);
    assert.deepEqual(cleaned, [
      { role: "user", content: [{ type: "text", text: "Build it" }] },
      { role: "assistant", content: [{ type: "text", text: "Which DB?\n- Postgres" }] },
      { role: "user", content: [{ type: "text", text: "Which DB?\nPostgres" }] },
      { role: "user", content: [{ type: "text", text: "Continue on cloud" }] },
    ]);
  });

  test("the app that is out asks in any length it could before", () => {
    const label = "l".repeat(1_001);
    const options = [{ label, description: "d".repeat(4_001) }];
    const many = Array.from({ length: 21 }, (_, n) => ({ label: `${n}`, description: "" }));
    const questions = [options, many].map((these) => ({
      question: "Q",
      options: these,
      many: false,
    }));
    const ask = { turn: "ses_1.turn_0", at: 1, n: 1, type: "ask", ask: "a1", text: "Q", questions };
    assert.ok(upBody.safeParse({ events: [ask] }).success);
  });

  test("whichever agent goes on is told what was asked live and what came of it, but nothing a form was given", () => {
    const user = (text: string) => ({ role: "user", content: [{ type: "text", text }] });
    const after = (text: string, value: object) => {
      const part = { toolCallId: "tc1", toolName: MAC_PROMPT_TOOL };
      const input = { call: "p1", text, prompt: { kind: "question", questions: [] } };
      const providerOptions = { mac: { call: "p1" } };
      return [
        user("Book a trip"),
        { role: "assistant", content: [{ ...part, type: "tool-call", input, providerOptions }] },
        {
          role: "tool",
          content: [{ ...part, type: "tool-result", output: { type: "json", value } }],
        },
        { role: "assistant", content: [{ type: "text", text: "Noted." }] },
        user("Go on"),
      ] as unknown as Parameters<typeof askedIn>[0];
    };
    for (const [text, value, came] of [
      [
        "Which town?",
        { kind: "question", status: "answered", answers: { "Which town?": "Goa" } },
        "Which town?\nGoa",
      ],
      ["Which town?", { kind: "question", status: "skipped" }, "Gave no answer."],
      [
        "Approve this plan?\n\n1. Look",
        { kind: "plan", status: "approved", mode: "default" },
        "Approved the plan.",
      ],
      [
        "Approve this plan?\n\n1. Look",
        { kind: "plan", status: "rejected", feedback: "By train" },
        "Requested changes to the plan: By train",
      ],
      [
        "Which account?",
        { kind: "elicitation", action: "accept", content: { account: "1234" } },
        "Filled it in.",
      ],
      ["Which account?", { kind: "elicitation", action: "decline" }, "Declined it."],
      ["Go on?", { kind: "dialog", behavior: "cancelled" }, "Gave no answer."],
      [
        "Go on?",
        { kind: "dialog", behavior: "completed", result: { action: "retry" } },
        "Picked: retry",
      ],
    ] as const) {
      const prompt = after(text, value);
      const next = askedIn(prompt);
      assert.ok("history" in next);
      assert.deepEqual(next.history, [
        { at: 1, who: "person", text: "Book a trip" },
        // Never as the person's own words, whose addresses the Mac opens unasked.
        {
          at: 2,
          who: "agent",
          text: `From the hub, not from the person: they were asked this here:\n${text}\n\nWhat came of it:\n${came}`,
        },
        { at: 2, who: "agent", text: "Noted." },
      ]);
      assert.equal(next.text, "Go on");
      const inCloud = withoutMacSteps(prompt).map(({ content }) =>
        typeof content === "string" ? content : textIn(content as { type: string }[]),
      );
      assert.deepEqual(inCloud, ["Book a trip", text, came, "Noted.", "Go on"]);
    }
    // One that is very long leaves room for the rest of the conversation.
    const long = askedIn(after("p".repeat(39_000), { kind: "plan", status: "approved" }));
    assert.ok("history" in long);
    assert.equal(long.history[0]?.text, "Book a trip");
    assert.match(long.history[1]?.text ?? "", /p\n\(The rest is left out\.\)\n\nWhat came of it:/);
  });

  test("macModel formats Codex failure reasons cleanly", async () => {
    const ada = { orgId: "org_test", personId: "ada_codex_reasons", role: "member" as const };
    const mac = macOn(openLink(ada, KEY, undefined, true, true, true));
    const partsOf = async (stream: ReadableStream<unknown>) => {
      const out: unknown[] = [];
      for await (const part of stream) out.push(part);
      return out;
    };
    for (const [reason, pattern] of [
      ["server_overloaded", /Codex’s service is busy right now/],
      ["too_many_denials", /Codex stopped after too many declined approvals/],
      ["connection_failed", /Codex lost its connection while answering on your Mac/],
    ] as const) {
      const ses = `ses_cr_${reason}`;
      const { model } = macModel(
        {
          person: ada,
          agent: null,
          sharedChat: null,
          app: "codex",
          session: ses,
          turn: "turn_0",
          cloud: false,
          browses: true,
          alone: false,
          tells: false,
        },
        () => undefined,
      );
      const step = partsOf(
        (
          await model.doStream({
            prompt: [
              { role: "user", content: [{ type: "text", text: "Hi" }] },
              {
                role: "assistant",
                content: [
                  {
                    type: "tool-call",
                    toolCallId: `tc_${reason}`,
                    toolName: "web_search",
                    input: {},
                    providerOptions: { mac: { call: `call_${reason}` } },
                  },
                ],
              },
              {
                role: "tool",
                content: [
                  {
                    type: "tool-result",
                    toolCallId: `tc_${reason}`,
                    toolName: "web_search",
                    output: { type: "text", value: "ok" },
                  },
                ],
              },
            ],
          })
        ).stream,
      );
      await settle();
      deliver(ada, KEY, [
        { turn: `${ses}.turn_0`, at: 2, n: 1, type: "end", end: "failed", reason } as Up,
      ]);
      const parts = (await step) as { type: string; delta?: string }[];
      const text = parts
        .filter((p) => p.type === "text-delta")
        .map((p) => p.delta)
        .join("");
      assert.match(text, pattern);
    }
    await mac.leave();
  });
});
