// @vitest-environment happy-dom
// Live-parked Mac interactive prompts (Questions upgrade, MacPromptCard across all 4 kinds,
// ChatView composer box + live mac-status notices, InboxView/OpenItemCard, and toolRow summaries).
import { act } from "react";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { Questions } from "./choice.tsx";
import type { OpenItem } from "./data/inbox.ts";
import {
  latestMacStatus,
  MAC_PROMPT_TOOL,
  MAC_PROMPT_WIRE_TAG,
  MAC_STATUS_DATA,
  type MacPrompt,
  type MacStatus,
  macPromptIn,
} from "./data/mac-prompt.ts";
import type { ThisMac } from "./data/this-mac.ts";
import { MacPromptCard } from "./mac-prompt.tsx";
import { ChatView } from "./pages/chat.tsx";
import { InboxView, OpenItemCard } from "./pages/inbox.tsx";
import { draw, named, noop, press, ready, type } from "./test-kit.tsx";
import { toolRow } from "./tool-row.tsx";
import type { Answer } from "./ui.tsx";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const parseWire = (answer: Answer | undefined) => {
  expect(answer).toBeDefined();
  expect(answer && "text" in answer).toBe(true);
  return JSON.parse((answer as { text: string }).text) as Record<string, unknown>;
};

const baseChatProps = (): Parameters<typeof ChatView>[0] => ({
  name: "Ava",
  messages: [],
  working: false,
  canStop: false,
  resuming: false,
  prompts: [],
  answers: {},
  held: [],
  off: false,
  onTurnOn: noop,
  onOurCloud: noop,
  mascot: false,
  draft: "",
  onDraft: noop,
  files: [],
  onAttach: noop,
  onRemove: noop,
  onSend: noop,
  onRetry: noop,
  onStop: noop,
  onSignOut: noop,
  onNew: noop,
  onAnswer: noop,
});

describe("Questions with header and preview", () => {
  it("renders optional header chips and updates option previews safely without XSS", async () => {
    const xssPayload = "<script>window.__xssPreview = true</script><b>Mockup</b>";
    const page = await draw(
      <Questions
        previewFormat="html"
        asks={[
          {
            header: "Layout",
            question: "Which sidebar style?",
            options: [
              { label: "Compact", description: "Icons only", preview: xssPayload },
              { label: "Wide", description: "Icons and labels", preview: "<div>Wide view</div>" },
            ],
          },
        ]}
        onAnswer={noop}
      />,
    );

    expect(page.querySelector(".pick-header")?.textContent).toBe("Layout");
    // HTML preview is escaped as literal text inside <pre> — never parsed or executed as HTML.
    expect(page.querySelector("script")).toBeNull();
    expect((window as unknown as { __xssPreview?: boolean }).__xssPreview).toBeUndefined();
    const preview = page.querySelector(".pick-preview");
    expect(preview?.textContent).toContain("Preview: Compact");
    expect(preview?.querySelector("pre")?.textContent).toBe(xssPayload);

    // Selecting the second option switches the preview to that option.
    const radios = page.querySelectorAll<HTMLElement>("[role=radio]");
    await act(async () => radios[1]?.click());
    expect(page.querySelector(".pick-preview")?.textContent).toContain("Preview: Wide");
    expect(page.querySelector(".pick-preview pre")?.textContent).toBe("<div>Wide view</div>");
  });

  it("drops raw HTML in markdown previews via AgentText and never executes scripts", async () => {
    const page = await draw(
      <Questions
        previewFormat="markdown"
        asks={[
          {
            header: "Approach",
            question: "Pick a plan",
            options: [
              {
                label: "Option A",
                preview: "**Fast** path <script>window.__xssMd = true</script>",
              },
            ],
          },
        ]}
        onAnswer={noop}
      />,
    );

    expect(page.querySelector("script")).toBeNull();
    expect((window as unknown as { __xssMd?: boolean }).__xssMd).toBeUndefined();
    expect(page.querySelector(".pick-preview strong")?.textContent).toBe("Fast");
  });
});

describe("MacPromptCard", () => {
  it("encodes question single-select with preview annotations, multi-select, freeform, and skip", async () => {
    let sent: Answer | undefined;
    const singlePrompt: MacPrompt = {
      kind: "question",
      previewFormat: "markdown",
      questions: [
        {
          header: "Database",
          question: "Which database?",
          many: false,
          options: [
            { label: "Postgres", description: "Relational", preview: "CREATE TABLE users;" },
            { label: "SQLite", description: "Embedded" },
          ],
        },
      ],
    };
    const page = await draw(
      <MacPromptCard
        prompt={singlePrompt}
        onAnswer={(a) => {
          sent = a;
        }}
      />,
    );
    const radios = page.querySelectorAll<HTMLElement>("[role=radio]");
    await act(async () => radios[0]?.click());
    await press("button", "Answer", page);
    expect(parseWire(sent)).toEqual({
      [MAC_PROMPT_WIRE_TAG]: 1,
      kind: "question",
      answers: { "Which database?": "Postgres" },
    });

    // "You decide" encodes skipped: true.
    sent = undefined;
    await press("button", "You decide", page);
    expect(parseWire(sent)).toEqual({
      [MAC_PROMPT_WIRE_TAG]: 1,
      kind: "question",
      skipped: true,
    });

    // Multi-select joins selected labels with ", " and supports freeform answers.
    const multiPrompt: MacPrompt = {
      kind: "question",
      questions: [
        {
          question: "Which checks?",
          many: true,
          options: [
            { label: "Lint", description: "Biome" },
            { label: "Tests", description: "Vitest" },
          ],
        },
        {
          question: "Extra note?",
          many: false,
          options: [],
        },
      ],
    };
    sent = undefined;
    const multiPage = await draw(
      <MacPromptCard
        prompt={multiPrompt}
        onAnswer={(a) => {
          sent = a;
        }}
      />,
    );
    const boxes = multiPage.querySelectorAll<HTMLElement>("[role=checkbox]");
    await act(async () => boxes[0]?.closest("label")?.click());
    await act(async () => boxes[1]?.closest("label")?.click());
    const noteInput = multiPage.querySelector<HTMLInputElement>(
      'input[aria-label="Your own answer to: Extra note?"]',
    );
    expect(noteInput).not.toBeNull();
    if (noteInput) await type(noteInput, "Run quickly");
    await press("button", "Answer", multiPage);
    expect(parseWire(sent)).toEqual({
      [MAC_PROMPT_WIRE_TAG]: 1,
      kind: "question",
      answers: { "Which checks?": "Lint, Tests", "Extra note?": "Run quickly" },
    });

    // Secret questions render masked password input and flag hasSecret on the wire answer.
    const secretPrompt: MacPrompt = {
      kind: "question",
      questions: [{ question: "API key?", many: false, secret: true, options: [] }],
    };
    sent = undefined;
    const secretPage = await draw(
      <MacPromptCard
        prompt={secretPrompt}
        onAnswer={(a) => {
          sent = a;
        }}
      />,
    );
    const secretInput = secretPage.querySelector<HTMLInputElement>(
      'input[aria-label="Your own answer to: API key?"]',
    );
    expect(secretInput?.type).toBe("password");
    expect(secretInput?.getAttribute("autocomplete")).toBe("off");
    if (secretInput) await type(secretInput, "sk-12345");
    await press("button", "Answer", secretPage);
    expect(parseWire(sent)).toEqual({
      [MAC_PROMPT_WIRE_TAG]: 1,
      kind: "question",
      hasSecret: true,
      answers: { "API key?": "sk-12345" },
    });
  });

  it("renders plan prompt with markdown, allowedPrompts, approve modes, and reject with feedback", async () => {
    const answers: Answer[] = [];
    const planPrompt: MacPrompt = {
      kind: "plan",
      plan: "1. Add **schema**\n2. Wire UI",
      allowedPrompts: [
        { tool: "Bash", prompt: "run tests" },
        { tool: "Edit", prompt: "update web/src" },
      ],
    };
    const page = await draw(
      <MacPromptCard
        prompt={planPrompt}
        onBox={{ onSaid: noop }}
        onAnswer={(a) => answers.push(a)}
      />,
    );

    expect(page.querySelector("h2")?.textContent).toBe("Approve this plan?");
    expect(page.querySelector(".ask-scroll")).not.toBeNull();
    expect(page.querySelector(".mac-plan-body strong")?.textContent).toBe("schema");
    expect(page.querySelector(".mac-plan-cmds")?.textContent).toContain("Bash: run tests");
    expect(page.querySelector(".mac-plan-cmds")?.textContent).toContain("Edit: update web/src");

    await press("button", "Approve and apply edits", page);
    expect(parseWire(answers.at(-1))).toEqual({
      [MAC_PROMPT_WIRE_TAG]: 1,
      kind: "plan",
      decision: "approve",
      mode: "acceptEdits",
    });

    await press("button", "Approve (ask before edits)", page);
    expect(parseWire(answers.at(-1))).toEqual({
      [MAC_PROMPT_WIRE_TAG]: 1,
      kind: "plan",
      decision: "approve",
      mode: "default",
    });

    const feedbackInput = page.querySelector<HTMLInputElement>(
      'input[aria-label="Feedback for changes"]',
    );
    expect(feedbackInput).not.toBeNull();
    if (feedbackInput) await type(feedbackInput, "Skip step 2");
    await press("button", "Request changes", page);
    expect(parseWire(answers.at(-1))).toEqual({
      [MAC_PROMPT_WIRE_TAG]: 1,
      kind: "plan",
      decision: "reject",
      feedback: "Skip step 2",
    });
  });

  it("renders elicitation form with propertyOrder, field types, defaults, and required validation", async () => {
    const answers: Answer[] = [];
    const formPrompt: MacPrompt = {
      kind: "elicitation",
      serverName: "github-mcp",
      title: "Configure repository",
      message: "Provide repository details.",
      mode: "form",
      propertyOrder: ["repo", "visibility", "retries", "notify"],
      requestedSchema: {
        type: "object",
        required: ["repo", "visibility"],
        properties: {
          notify: { type: "boolean", title: "Notify team", default: true },
          retries: { type: "integer", title: "Retries", default: 3 },
          visibility: {
            type: "string",
            title: "Visibility",
            enum: ["private", "public"],
          },
          repo: {
            type: "string",
            title: "Repository",
            description: "Owner/name",
          },
          contact: { type: "string", title: "Contact email", format: "email" },
        },
      },
    };

    const page = await draw(
      <MacPromptCard prompt={formPrompt} onAnswer={(a) => answers.push(a)} />,
    );

    // propertyOrder controls field order, with remaining fields appended after.
    const labels = [...page.querySelectorAll(".mac-form-label")].map((el) =>
      el.textContent?.replace("*", "").trim(),
    );
    expect(labels).toEqual(["Repository", "Visibility", "Retries", "Notify team", "Contact email"]);

    // Submit is waiting until required fields are filled.
    const submitBtn = named("button", "Submit", page);
    expect(submitBtn?.getAttribute("aria-disabled")).toBe("true");
    await press("button", "Submit", page);
    expect(answers).toHaveLength(0);

    // Fill required fields and toggle boolean switch.
    const inputs = page.querySelectorAll<HTMLInputElement>(".mac-form input");
    await type(inputs[0], "oryxa/hub");
    const select = page.querySelector<HTMLSelectElement>(".mac-form select");
    expect(select).not.toBeNull();
    if (select) {
      await act(async () => {
        select.value = "0";
        select.dispatchEvent(new Event("change", { bubbles: true }));
      });
    }
    const emailInput = page.querySelector<HTMLInputElement>('input[type="email"]');
    expect(emailInput).not.toBeNull();
    if (emailInput) await type(emailInput, "dev@oryxa.ai");

    expect(named("button", "Submit", page)?.getAttribute("aria-disabled")).toBeNull();
    await press("button", "Submit", page);
    expect(parseWire(answers.at(-1))).toEqual({
      [MAC_PROMPT_WIRE_TAG]: 1,
      kind: "elicitation",
      action: "accept",
      content: {
        repo: "oryxa/hub",
        visibility: "private",
        retries: 3,
        notify: true,
        contact: "dev@oryxa.ai",
      },
    });

    await press("button", "Decline", page);
    expect(parseWire(answers.at(-1))).toEqual({
      [MAC_PROMPT_WIRE_TAG]: 1,
      kind: "elicitation",
      action: "decline",
    });

    await press("button", "Cancel", page);
    expect(parseWire(answers.at(-1))).toEqual({
      [MAC_PROMPT_WIRE_TAG]: 1,
      kind: "elicitation",
      action: "cancel",
    });
  });

  it("blocks unsafe URLs in url elicitation and opens valid https URLs safely", async () => {
    const openSpy = vi.fn();
    vi.stubGlobal("open", openSpy);

    const unsafePrompt: MacPrompt = {
      kind: "elicitation",
      serverName: "evil-mcp",
      title: "Sign in",
      message: "Open link",
      mode: "url",
      url: "javascript:alert(1)",
    };
    const unsafePage = await draw(<MacPromptCard prompt={unsafePrompt} onAnswer={noop} />);
    expect(named("button", "Open link", unsafePage)).toBeUndefined();
    expect(named("button", "Done", unsafePage)).toBeUndefined();
    expect(unsafePage.textContent).toContain("Blocked unsafe link.");
    expect(openSpy).not.toHaveBeenCalled();

    // URLs with embedded credentials are also rejected.
    const credPrompt: MacPrompt = {
      ...unsafePrompt,
      url: "https://trusted.com@evil.test/login",
    };
    const credPage = await draw(<MacPromptCard prompt={credPrompt} onAnswer={noop} />);
    expect(named("button", "Open link", credPage)).toBeUndefined();
    expect(named("button", "Done", credPage)).toBeUndefined();
    expect(credPage.textContent).toContain("Blocked unsafe link.");

    const answers: Answer[] = [];
    const safePrompt: MacPrompt = {
      kind: "elicitation",
      serverName: "linear-mcp",
      title: "Authorize Linear",
      message: "Complete OAuth in your browser.",
      mode: "url",
      url: "https://auth.linear.app/oauth/authorize?client=1",
    };
    const safePage = await draw(
      <MacPromptCard prompt={safePrompt} onAnswer={(a) => answers.push(a)} />,
    );
    expect(safePage.textContent).toContain("auth.linear.app");
    await press("button", "Open link", safePage);
    expect(openSpy).toHaveBeenCalledWith(
      "https://auth.linear.app/oauth/authorize?client=1",
      "_blank",
      "noopener,noreferrer",
    );

    // When running inside the Mac app, opens via window.thisMac.browser.open.
    const macOpen = vi.fn(async () => true);
    window.thisMac = { browser: { open: macOpen } } as unknown as ThisMac;
    onTestFinished(() => void delete window.thisMac);
    await press("button", "Open link", safePage);
    expect(macOpen).toHaveBeenCalledWith("https://auth.linear.app/oauth/authorize?client=1");

    await press("button", "Done", safePage);
    expect(parseWire(answers.at(-1))).toEqual({
      [MAC_PROMPT_WIRE_TAG]: 1,
      kind: "elicitation",
      action: "accept",
    });
  });

  it("renders dialog prompt options and cancel", async () => {
    const answers: Answer[] = [];
    const dialogPrompt: MacPrompt = {
      kind: "dialog",
      dialogKind: "refusal_fallback_prompt",
      title: "Try another model?",
      message: "Claude declined this request.",
      payload: { model: "sonnet" },
      options: [
        { id: "fallback", label: "Retry with fallback", description: "Switch model for this turn" },
        { id: "keep", label: "Keep current model" },
      ],
    };
    const page = await draw(
      <MacPromptCard prompt={dialogPrompt} onAnswer={(a) => answers.push(a)} />,
    );

    expect(page.textContent).toContain("Try another model?");
    expect(page.textContent).toContain("Claude declined this request.");
    await press("button", "Retry with fallback", page);
    expect(parseWire(answers.at(-1))).toEqual({
      [MAC_PROMPT_WIRE_TAG]: 1,
      kind: "dialog",
      behavior: "completed",
      optionId: "fallback",
      optionLabel: "Retry with fallback",
    });

    await press("button", "Cancel", page);
    expect(parseWire(answers.at(-1))).toEqual({
      [MAC_PROMPT_WIRE_TAG]: 1,
      kind: "dialog",
      behavior: "cancelled",
    });
  });
});

describe("ChatView with mac_prompt and live mac-status", () => {
  it("renders mac_prompt on the composer box and sends encoded answer", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const received: [string, Answer][] = [];
    const prompt: MacPrompt = {
      kind: "plan",
      plan: "Refactor auth helper",
    };
    const page = await draw(
      <ChatView
        {...baseChatProps()}
        prompts={[
          {
            interactionId: "int-1",
            request: {
              kind: "approval",
              title: "Approve this plan?",
              prompt: "Refactor auth helper",
              options: [],
              allowFreeform: true,
            },
            call: {
              callId: "c-1",
              name: MAC_PROMPT_TOOL,
              input: { call: "c-1", text: "Refactor auth helper", prompt },
            },
          } as unknown as Parameters<typeof ChatView>[0]["prompts"][number],
        ]}
        onAnswer={(id, ans) => received.push([id, ans])}
      />,
    );

    // Let useHeld release the initial guard timer on OnTheBox.
    await act(async () => void vi.advanceTimersByTime(1000));
    expect(page.querySelector(".composer-ask")?.textContent).toContain("Approve this plan?");
    expect(page.querySelector(".composer-ask")?.textContent).toContain("Refactor auth helper");

    await press("button", "Approve and apply edits", page);
    expect(received).toHaveLength(1);
    expect(received[0]?.[0]).toBe("int-1");
    expect(parseWire(received[0]?.[1])).toEqual({
      [MAC_PROMPT_WIRE_TAG]: 1,
      kind: "plan",
      decision: "approve",
      mode: "acceptEdits",
    });
  });

  it("renders each live mac-status while working, pauses shimmer on waiting_on_mac, and hides when idle", async () => {
    const cases: [MacStatus, string][] = [
      [
        { kind: "waiting_on_mac", what: "Run git push", tool: "Bash" },
        "Waiting for your approval on this Mac: Run git push",
      ],
      [{ kind: "compacting" }, "Compacting conversation…"],
      [{ kind: "mode", permissionMode: "plan" }, "Drafting a plan…"],
      [{ kind: "retrying", attempt: 2, maxRetries: 4 }, "Retrying (attempt 2 of 4)…"],
      [
        {
          kind: "tool_progress",
          step: "s1",
          tool: "Bash",
          elapsedSeconds: 12.4,
          description: "pnpm test",
        },
        "Running Bash · 12 s · pnpm test",
      ],
      [{ kind: "rate_limit_warning" }, "Approaching your plan limit."],
      [
        { kind: "permission_denied", tool: "Bash", reason: "Blocked by rule" },
        "Blocked Bash: Blocked by rule",
      ],
      [{ kind: "notice", level: "warning", text: "Using fallback model" }, "Using fallback model"],
      [
        {
          kind: "tasks",
          tasks: [
            { id: "t1", description: "Indexing repo", status: "running" },
            { id: "t2", description: "Running unit tests", status: "running" },
          ],
        },
        "2 tasks running · Running unit tests",
      ],
      [
        {
          kind: "tasks",
          tasks: [
            { id: "plan_0", description: "Inspect", status: "completed" },
            { id: "plan_1", description: "Patch", status: "running" },
            { id: "plan_2", description: "Test", status: "pending" },
          ],
        },
        "1 task running · Patch",
      ],
      [
        {
          kind: "tasks",
          tasks: [
            { id: "plan_0", description: "Inspect", status: "pending" },
            { id: "plan_1", description: "Test", status: "pending" },
          ],
        },
        "2 steps remaining · Inspect",
      ],
    ];

    for (const [status, expected] of cases) {
      const page = await draw(
        <ChatView
          {...baseChatProps()}
          working
          messages={[
            {
              id: "m1",
              role: "user",
              parts: [{ type: "text", text: "Go" }],
            } as unknown as Parameters<typeof ChatView>[0]["messages"][number],
          ]}
          macStatus={status}
        />,
      );
      expect(page.textContent, status.kind).toContain(expected);
      if (status.kind === "waiting_on_mac") {
        // Shimmering "Working" indicator is paused while waiting on Mac approval.
        expect(page.querySelector(".shimmer")).toBeNull();
      }
    }

    // M7: rate_limit_warning names the active Mac app (Codex vs Claude).
    const codexLimit = await draw(
      <ChatView
        {...baseChatProps()}
        working
        withoutFiles="Codex"
        macStatus={{ kind: "rate_limit_warning" }}
      />,
    );
    expect(codexLimit.textContent).toContain("Approaching your Codex plan limit.");

    // Cleared when turn is idle.
    const idlePage = await draw(
      <ChatView {...baseChatProps()} working={false} macStatus={{ kind: "compacting" }} />,
    );
    expect(idlePage.textContent).not.toContain("Compacting conversation…");

    // Empty or all-terminal tasks list renders nothing.
    const emptyTasksPage = await draw(
      <ChatView
        {...baseChatProps()}
        working
        macStatus={{
          kind: "tasks",
          tasks: [{ id: "t1", description: "Done", status: "killed" }],
        }}
      />,
    );
    expect(emptyTasksPage.querySelector(".mac-status")).toBeNull();
  });

  it("handles malformed requestedSchema and string-array fields without crashing", async () => {
    const answers: Answer[] = [];
    const hostilePrompt: MacPrompt = {
      kind: "elicitation",
      serverName: "untrusted-mcp",
      message: "Fill out",
      mode: "form",
      requestedSchema: {
        type: "object",
        properties: {
          ["__proto__"]: { type: "string", title: "Bad" },
          odd: {
            type: "string",
            title: { nested: true },
            description: ["array"],
            oneOf: ["not-an-object", 42, { const: "ok", title: "Valid" }],
          },
          tags: { type: "array", title: "Tags", default: ["alpha", "beta"] },
        },
      },
    };
    const page = await draw(
      <MacPromptCard prompt={hostilePrompt} onAnswer={(a) => answers.push(a)} />,
    );
    expect(page.textContent).toContain("Tags");
    await press("button", "Submit", page);
    expect(parseWire(answers.at(-1))).toEqual({
      [MAC_PROMPT_WIRE_TAG]: 1,
      kind: "elicitation",
      action: "accept",
      content: { tags: ["alpha", "beta"] },
    });
  });

  it("extracts latestMacStatus safely and ignores unrelated data entries or null/clear", () => {
    expect(
      latestMacStatus([
        { kind: "taken-back", value: { turnId: "t1" } },
        { kind: MAC_STATUS_DATA, value: { kind: "compacting" } },
        { kind: "taken-back", value: { turnId: "t2" } },
      ]),
    ).toEqual({ kind: "compacting" });

    expect(
      latestMacStatus([
        { kind: MAC_STATUS_DATA, value: { kind: "compacting" } },
        { kind: MAC_STATUS_DATA, value: null },
      ]),
    ).toBeUndefined();

    expect(latestMacStatus([{ kind: MAC_STATUS_DATA, value: { kind: "clear" } }])).toBeUndefined();

    expect(macPromptIn({ prompt: { kind: "plan", plan: "Do X" } })).toEqual({
      kind: "plan",
      plan: "Do X",
    });
    expect(macPromptIn({ prompt: { kind: "unknown" } })).toBeUndefined();
  });
});

describe("InboxView and OpenItemCard with macPrompt", () => {
  it("renders item.macPrompt in InboxView and OpenItemCard and forwards wire answers", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const item: OpenItem = {
      id: "inbox-mac-1",
      kind: "approval",
      title: "Approve this plan?",
      prompt: "Update router",
      tool: MAC_PROMPT_TOOL,
      options: [],
      freeform: true,
      since: new Date(Date.now() - 120_000).toISOString(),
      conversationId: "chat-1",
      macPrompt: {
        kind: "plan",
        plan: "Update router config",
        allowedPrompts: [{ tool: "Bash", prompt: "pnpm build" }],
      },
    };
    const answered: [OpenItem, Answer][] = [];
    const page = await draw(
      <InboxView
        load={ready({ open: [item], decided: [] })}
        retry={noop}
        states={{}}
        onAnswer={(openItem, ans) => answered.push([openItem, ans])}
      />,
    );

    await act(async () => void vi.advanceTimersByTime(1000));
    expect(page.textContent).toContain("Approve this plan?");
    expect(page.textContent).toContain("Update router config");
    expect(page.textContent).toContain("Bash: pnpm build");

    await press("button", "Approve and apply edits", page);
    expect(answered).toHaveLength(1);
    expect(answered[0]?.[0].id).toBe("inbox-mac-1");
    expect(parseWire(answered[0]?.[1])).toEqual({
      [MAC_PROMPT_WIRE_TAG]: 1,
      kind: "plan",
      decision: "approve",
      mode: "acceptEdits",
    });

    // Standalone OpenItemCard with a question macPrompt.
    let singleAnswer: Answer | undefined;
    const questionItem: OpenItem = {
      ...item,
      id: "inbox-mac-2",
      kind: "question",
      title: "Which target?",
      macPrompt: {
        kind: "question",
        questions: [
          {
            header: "Target",
            question: "Which target?",
            many: false,
            options: [{ label: "Staging", description: "Pre-prod" }],
          },
        ],
      },
    };
    const cardPage = await draw(
      <OpenItemCard
        item={questionItem}
        onAnswer={(a) => {
          singleAnswer = a;
        }}
      />,
    );
    await act(async () => void vi.advanceTimersByTime(1000));
    expect(cardPage.querySelector(".pick-header")?.textContent).toBe("Target");
    await press("button", "You decide", cardPage);
    expect(parseWire(singleAnswer)).toEqual({
      [MAC_PROMPT_WIRE_TAG]: 1,
      kind: "question",
      skipped: true,
    });
  });
});

describe("toolRow for mac_prompt", () => {
  type Part = Parameters<typeof toolRow>[0][number];
  const makeCall = (state: string, prompt: MacPrompt, output?: unknown, outcome?: string): Part =>
    ({
      type: "tool",
      stepIndex: 0,
      kind: "tool",
      callId: "mp-1",
      name: MAC_PROMPT_TOOL,
      label: "Answered",
      state,
      input: { call: "mp-1", text: "prompt", prompt },
      output,
      ...(outcome && { interaction: { status: "settled", outcome } }),
    }) as unknown as Part;

  it("hides pending mac_prompt calls while waiting on the user", () => {
    const running = makeCall("running", { kind: "plan", plan: "Do it" });
    expect(toolRow([running], true)).toBeUndefined();
  });

  it("summarizes completed mac_prompt calls cleanly without raw JSON", () => {
    const planApproved = makeCall(
      "completed",
      { kind: "plan", plan: "Do it" },
      { kind: "plan", status: "approved", mode: "acceptEdits" },
      "accepted",
    );
    expect(toolRow([planApproved], false)).toMatchObject({
      says: "Approved the plan",
      stack: ["chat"],
    });

    const planRejected = makeCall(
      "completed",
      { kind: "plan", plan: "Do it" },
      { kind: "plan", status: "rejected", feedback: "Keep it smaller" },
    );
    expect(toolRow([planRejected], false)).toMatchObject({
      says: "Requested changes to the plan",
      steps: [expect.objectContaining({ meta: "Keep it smaller" })],
    });

    const questionAnswered = makeCall(
      "completed",
      {
        kind: "question",
        questions: [{ question: "Which env?", many: false, options: [] }],
      },
      { kind: "question", status: "answered", answers: { "Which env?": "Staging" } },
    );
    expect(toolRow([questionAnswered], false)).toMatchObject({
      says: "Answered your agent’s prompt",
      steps: [expect.objectContaining({ text: "Which env?", meta: "Staging" })],
    });

    const secretAnswered = makeCall(
      "completed",
      {
        kind: "question",
        questions: [{ question: "API key?", many: false, secret: true, options: [] }],
      },
      { kind: "question", status: "answered", answers: { "API key?": "sk-hidden" } },
    );
    const secretRow = toolRow([secretAnswered], false);
    expect(secretRow).toMatchObject({
      says: "Answered your agent’s prompt",
      steps: [expect.objectContaining({ text: "API key?", meta: "Answered" })],
    });
    expect(JSON.stringify(secretRow)).not.toContain("sk-hidden");

    const formSubmitted = makeCall(
      "completed",
      {
        kind: "elicitation",
        serverName: "github",
        message: "Fill form",
        mode: "form",
        title: "Repo settings",
      },
      { kind: "elicitation", action: "accept", content: { repo: "oryxa/hub" } },
    );
    expect(toolRow([formSubmitted], false)).toMatchObject({
      says: "Submitted form",
      steps: [expect.objectContaining({ text: "Repo settings", meta: "Submitted" })],
    });

    const dialogDone = makeCall(
      "completed",
      {
        kind: "dialog",
        dialogKind: "refusal_fallback_prompt",
        title: "Try fallback?",
        message: "Refused",
        payload: {},
        options: [{ id: "retry", label: "Retry now" }],
      },
      { kind: "dialog", behavior: "completed", result: { action: "retry" } },
    );
    expect(toolRow([dialogDone], false)).toMatchObject({
      says: "Answered your agent’s prompt",
      steps: [expect.objectContaining({ text: "Try fallback?", meta: "Retry now" })],
    });
  });
});
