import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  approvalSheetHtml,
  approvalViewModel,
  DEFAULT_TO_NO_ARM_MS,
  escapeHtml,
  MAX_APPROVAL_DETAIL,
} from "./approval-view.ts";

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

  test("enforces defaultToNo arming delay, suppressAlwaysAllow, and surfaces escalation metadata", () => {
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
    assert.equal(view.armDelayMs, DEFAULT_TO_NO_ARM_MS);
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
