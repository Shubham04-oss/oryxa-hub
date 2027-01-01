import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { registerHooks } from "node:module";
import { describe, test } from "node:test";
import { setTimeout as nap } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import type { BrowserWindow } from "electron";
import type { ApprovalSheetPayload } from "./approval-preload.ts";
import {
  ARM_MS,
  approvalSheetHtml,
  approvalViewModel,
  escapeHtml,
  MAX_APPROVAL_DETAIL,
} from "./approval-view.ts";

const asked = { what: "Run this?", detail: "ls", lasts: "once" } as const;

describe("a sheet over the window", () => {
  /** A window that is there, and shows what is loaded into it at once. */
  class Window extends EventEmitter {
    static made: Window[] = [];
    destroyed = false;
    shown = false;
    webContents = Object.assign(new EventEmitter(), {
      setWindowOpenHandler: () => undefined,
      ipc: Object.assign(new EventEmitter(), { handle: () => undefined }),
      send: (channel: string) => this.told.push(channel),
    });
    told: string[] = [];
    constructor() {
      super();
      Window.made.push(this);
    }
    isDestroyed = () => this.destroyed;
    destroy = () => {
      this.destroyed = true;
    };
    show = () => {
      this.shown = true;
    };
    loadURL = async () => void this.emit("ready-to-show");
    /** What its Allow button says. */
    allow = () => this.webContents.ipc.emit("approval:decide", {}, true);
  }
  Object.assign(globalThis, { StandInWindow: Window });
  const electron =
    "export const BrowserWindow = globalThis.StandInWindow; export const app = { getAppPath: () => '' }; export const nativeTheme = {};";
  registerHooks({
    resolve: (name, context, next) =>
      name === "electron"
        ? { url: `data:text/javascript,${encodeURIComponent(electron)}`, shortCircuit: true }
        : next(name, context),
  });

  test("a second click, meant for the last one, is no yes to the next", async () => {
    const { showApprovalSheet } = await import("./approval-sheet.ts");
    const parent = new Window() as unknown as BrowserWindow;
    const answers: boolean[] = [];
    void showApprovalSheet(parent, asked, new AbortController().signal).then((yes) =>
      answers.push(yes),
    );
    const sheet = Window.made.at(-1);
    assert.ok(sheet?.shown);
    sheet.allow();
    await nap(ARM_MS / 2);
    sheet.allow();
    await nap(0);
    assert.deepEqual([answers, sheet.told], [[], []]);
    assert.ok(ARM_MS > 500, "a double click on a Mac may take that long");
    await nap(ARM_MS / 2 + 20);
    assert.deepEqual(sheet.told, ["approval:armed"]);
    sheet.allow();
    await nap(0);
    assert.deepEqual(answers, [true]);
  });

  /** The page of a sheet, as far as its own script needs one. */
  async function page(view: ApprovalSheetPayload, height = 200) {
    class Part extends EventEmitter {
      textContent = "";
      className = "";
      disabled = false;
      hidden = false;
      classList = {
        add: () => undefined,
        remove: () => undefined,
        toggle: (_: string, on: boolean) => {
          this.hidden = on;
        },
      };
      removeAttribute = () => undefined;
      scrollTop = 0;
      clientHeight = 200;
      scrollHeight = 200;
      childElementCount = 0;
      addEventListener = this.on;
      appendChild = () => undefined;
      focus = () => {
        document.activeElement = this;
      };
      click = () => this.disabled || this.emit("click");
    }
    const parts: Record<string, Part> = {};
    const document = {
      activeElement: undefined as Part | undefined,
      createElement: () => new Part(),
      getElementById: (id: string) => {
        parts[id] ??= new Part();
        return parts[id];
      },
    };
    const said: boolean[] = [];
    let arm = () => {};
    const window = Object.assign(new Part(), {
      approvalSheet: {
        load: async () => view,
        onArmed: (then: () => void) => {
          arm = then;
        },
        decide: (allow: boolean) => said.push(allow),
      },
    });
    const html = approvalSheetHtml("n");
    const allow = document.getElementById("allow");
    document.getElementById("all").scrollHeight = height;
    allow.disabled = /<button id="allow"[^>]* disabled/.test(html);
    runInNewContext(/<script[^>]*>([\s\S]*)<\/script>/.exec(html)?.[1] ?? "", { window, document });
    await nap(0);
    const part = (id: string) => document.getElementById(id);
    const up = async () => {
      arm();
      await nap(0);
    };
    return { allow, said, part, window, arm: up };
  }

  test("Allow is dead until the sheet has been up long enough, on each of them", async () => {
    const { allow, said, arm } = await page(approvalViewModel(asked));
    allow.click();
    assert.deepEqual([allow.disabled, said], [true, []]);
    await arm();
    allow.click();
    assert.deepEqual(said, [true]);
  });

  test("Allow is dead until the end of all it says was there to see, by mouse or by keyboard", async () => {
    const view = approvalViewModel({ ...asked, detail: "echo step\n".repeat(60) });
    const byHand = await page(view, 1_000);
    const [text, toEnd] = [byHand.part("all"), byHand.part("to-end")];
    await byHand.arm();
    for (const [scrollTop, isDead] of [
      [0, true],
      [700, true],
      [800, false],
      // It was seen, so going back up to read changes nothing.
      [0, false],
    ] as const) {
      text.scrollTop = scrollTop;
      text.emit("scroll");
      assert.deepEqual([byHand.allow.disabled, toEnd.hidden], [isDead, !isDead], `${scrollTop}`);
    }
    // Enter on the button that goes there is that, and not a no.
    const byKey = await page(view, 1_000);
    const button = byKey.part("to-end");
    button.focus();
    byKey.window.emit("keydown", { key: "Enter", preventDefault: () => assert.fail() });
    button.click();
    assert.equal(byKey.allow.disabled, true, "not before it has been up long enough");
    await byKey.arm();
    byKey.allow.click();
    assert.deepEqual(byKey.said, [true]);
    const html = approvalSheetHtml("n");
    // Only this one scrolls, and all that the sheet says is in it: nothing in there has an end of its own.
    const [, all = ""] =
      /<section id="all" tabindex="0" aria-label="[^"]+">([\s\S]*)<\/section>/.exec(html) ?? [];
    for (const id of ["title", "badges", "warning", "reason", "blocked-path", "lasts", "detail"])
      assert.match(all, new RegExp(`id="${id}"`));
    assert.doesNotMatch(html, /max-height/);
    assert.match(html, /#all {[^}]* overflow-wrap: anywhere;/, "nor is anything off to the side");
    assert.equal(html.match(/overflow[-\w]*: auto/g)?.length, 1);
    assert.match(html, /<button id="allow"[^>]* aria-describedby="to-end"/);
  });
});

describe("trusted approval sheet view-model and HTML", () => {
  test("escapeHtml neutralizes every HTML-significant character", () => {
    assert.equal(
      escapeHtml(`<script attr="x" alt='y'>a & b</script>`),
      "&lt;script attr=&quot;x&quot; alt=&#39;y&#39;&gt;a &amp; b&lt;/script&gt;",
    );
  });

  test("renders long commands (>2,000 chars and >30 lines) in full with stats instead of refusing", () => {
    const detail = Array.from({ length: 60 }, (_, i) => `echo "line ${i}: ${"x".repeat(40)}"`).join(
      "\n",
    );
    assert.ok(detail.length > 2_000);
    const view = approvalViewModel({
      what: "Run this with access to your whole Mac?",
      detail,
      lasts: "once",
      tool: "Bash",
    });
    assert.equal(view.tooLarge, false);
    assert.equal(view.detail, detail);
    assert.equal(view.lastsLabel, "Allowed once");
    assert.equal(view.tool, "Bash");
    assert.match(view.stats, /60 lines/);
  });

  test("refuses payloads above MAX_APPROVAL_DETAIL rather than allowing unseen text", () => {
    const detail = "a".repeat(MAX_APPROVAL_DETAIL + 10);
    const view = approvalViewModel({
      what: "Write this file?",
      detail,
      lasts: "once",
    });
    assert.equal(view.tooLarge, true);
    assert.match(view.detail, /too large/i);
    assert.ok(view.detail.length < 2_000);
  });

  test("enforces defaultToNo, suppressAlwaysAllow, and surfaces escalation metadata", () => {
    const view = approvalViewModel({
      what: "Run this with access to your whole Mac?",
      detail: "rm -rf /tmp/foo",
      lasts: "conversation",
      tool: "Bash",
      blockedPath: "/etc/hosts",
      reason: "Matched safety check",
      warning: "Link leads outside workspace",
      defaultToNo: true,
      suppressAlwaysAllow: true,
      agentId: "agent-sub-1",
    });
    assert.equal(view.lastsLabel, "Allowed once");
    assert.equal(view.defaultToNo, true);
    assert.equal(view.blockedPath, "/etc/hosts");
    assert.equal(view.reason, "Matched safety check");
    assert.equal(view.warning, "Link leads outside workspace");
    assert.equal(view.agentId, "agent-sub-1");
  });

  test("approvalSheetHtml locks down CSP with nonce, escapes nonce, and never uses innerHTML", () => {
    const nonce = `abc"123<script>`;
    const html = approvalSheetHtml(nonce);
    assert.match(html, /default-src 'none'/);
    assert.match(html, /img-src 'none'/);
    assert.match(html, /connect-src 'none'/);
    assert.match(html, /form-action 'none'/);
    assert.match(html, /base-uri 'none'/);
    assert.ok(!html.includes(`nonce="${nonce}"`), "raw unescaped nonce must not appear");
    assert.ok(html.includes(escapeHtml(nonce)));
    assert.ok(!/innerHTML|outerHTML|document\.write/i.test(html));
    assert.match(html, /\.textContent\s*=/);
    assert.match(html, /Don’t Allow/);
    assert.match(html, /event\.key === "Escape"/);
    assert.match(html, /document\.activeElement !== allowBtn/);
  });
});
