// Pure, Electron-free view-model and CSP-locked HTML shell for desktop/src/approval-sheet.ts.
// Kept free of Electron runtime imports so Node unit tests verify every security rule directly.
import type { ApprovalSheetPayload } from "./approval-preload.ts";
import type { Question } from "./local/driver.ts";

/** Maximum detail size rendered in full; above this, we refuse rather than approving unseen text. */
export const MAX_APPROVAL_DETAIL = 200_000;
/** How long a sheet is up before Allow works: a double click on the last one is no yes to this one. */
export const ARM_MS = 400;

/** Strict HTML entity escaping for any string placed in markup. */
export function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** Builds the pure, testable view-model shown by the approval sheet for a given Question. */
export function approvalViewModel(question: Question): ApprovalSheetPayload {
  const tooLarge = question.detail.length > MAX_APPROVAL_DETAIL;
  const lines = question.detail ? question.detail.split("\n").length : 0;
  const chars = question.detail.length;
  const detail = tooLarge
    ? `${question.detail.slice(0, 1_000)}…\n\nThis request is too large (${chars.toLocaleString("en-US")} characters) to inspect here in full, so it cannot be allowed.`
    : question.detail;
  const lastsLabel =
    question.lasts === "conversation" && !question.suppressAlwaysAllow
      ? "Allowed for this conversation"
      : "Allowed once";
  const defaultToNo = Boolean(question.defaultToNo);
  const stats =
    lines > 1 || chars > 200
      ? `${lines.toLocaleString("en-US")} ${lines === 1 ? "line" : "lines"} · ${chars.toLocaleString("en-US")} chars`
      : "";
  return {
    what: question.what,
    detail,
    lastsLabel,
    ...(question.tool && { tool: question.tool }),
    ...(question.blockedPath && { blockedPath: question.blockedPath }),
    ...(question.reason && { reason: question.reason }),
    ...(question.warning && { warning: question.warning }),
    ...(question.agentId && { agentId: question.agentId }),
    defaultToNo,
    tooLarge,
    stats,
  };
}

/**
 * Static HTML shell for the approval sheet. Locked down with a per-sheet CSP nonce; untrusted text
 * is NEVER interpolated into HTML — it is loaded via IPC and assigned exclusively via `textContent`.
 */
export function approvalSheetHtml(nonce: string): string {
  const safeNonce = escapeHtml(nonce);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${safeNonce}'; script-src 'nonce-${safeNonce}'; img-src 'none'; connect-src 'none'; form-action 'none'; base-uri 'none';">
<title>Approval Required</title>
<style nonce="${safeNonce}">
  /* The design's own colours (web/src/styles/tokens.css), in the look that the app wears. */
  :root {
    color-scheme: light dark;
    --page: light-dark(#f5f5f6, #1b1b1e);
    --raised: light-dark(#ffffff, #27272b);
    --well: light-dark(#e9e9ec, #3a3a41);
    --ink: light-dark(#1d1d1f, #f5f5f7);
    --soft: light-dark(#3f3f44, #d2d2d7);
    --mute: light-dark(#66666c, #adadb5);
    --line: light-dark(#0000001a, #ffffff1f);
    --btn: light-dark(#1d1d1f, #f5f5f7);
    --btnink: light-dark(#ffffff, #1d1d1f);
    --bad: light-dark(#b3261e, #ff9c94);
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 18px 20px 16px;
    font: 13px/1.45 -apple-system, BlinkMacSystemFont, "SF Pro Text", "Helvetica Neue", sans-serif;
    background: var(--page);
    color: var(--ink);
    cursor: default;
    display: flex;
    flex-direction: column;
    height: 100vh;
    overflow: hidden;
    user-select: none;
  }
  header { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; margin-bottom: 10px; flex-shrink: 0; }
  h1 { margin: 0; font-size: 15px; font-weight: 600; line-height: 1.3; word-break: break-word; max-height: 64px; overflow-y: auto; }
  .badges { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 10px; flex-shrink: 0; }
  .badge {
    font-size: 11px;
    font-weight: 500;
    padding: 2px 8px;
    border-radius: 999px;
    background: var(--well);
    color: var(--soft);
  }
  .badge.caution { background: transparent; color: var(--bad); box-shadow: inset 0 0 0 1px var(--bad); }
  .meta-box {
    margin-bottom: 8px;
    padding: 8px 10px;
    border-radius: 7px;
    font-size: 12px;
    line-height: 1.4;
    max-height: 76px;
    overflow-y: auto;
    flex-shrink: 0;
    white-space: pre-wrap;
    word-break: break-word;
    user-select: text;
  }
  .meta-warning { border: 1px solid var(--bad); color: var(--bad); }
  .meta-reason { background: var(--raised); border: 1px solid var(--line); color: var(--soft); }
  .meta-path { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, monospace; font-size: 11.5px; }
  .detail-wrap {
    flex: 1 1 auto;
    min-height: 80px;
    display: flex;
    flex-direction: column;
    border: 1px solid var(--line);
    border-radius: 12px;
    background: var(--raised);
    overflow: hidden;
  }
  .detail-bar {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 5px 10px;
    font-size: 11px;
    color: var(--mute);
    border-bottom: 1px solid var(--line);
  }
  pre {
    margin: 0;
    padding: 10px 12px;
    flex: 1 1 auto;
    overflow: auto;
    font: 12px/1.45 ui-monospace, SFMono-Regular, Menlo, Monaco, monospace;
    cursor: text;
    white-space: pre-wrap;
    word-break: break-word;
    user-select: text;
  }
  footer {
    margin-top: 14px;
    display: flex;
    justify-content: flex-end;
    align-items: center;
    gap: 8px;
    flex-shrink: 0;
  }
  button {
    font: 13px/1 -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif;
    font-weight: 600;
    height: 32px;
    padding: 0 16px;
    border-radius: 999px;
    border: 0;
    cursor: default;
    min-width: 96px;
  }
  button:focus-visible { outline: 2px solid var(--ink); outline-offset: 2px; }
  button:active:not(:disabled) { opacity: 0.75; }
  #deny { background: var(--well); color: var(--ink); }
  #allow { background: var(--btn); color: var(--btnink); }
  #allow.danger { background: #b3261e; color: #ffffff; }
  #allow:disabled { opacity: 0.45; }
  #to-end { margin-right: auto; padding-left: 4px; background: transparent; color: var(--ink); text-decoration: underline; }
  pre:focus-visible { outline: 2px solid var(--ink); outline-offset: -2px; }
  .hidden { display: none; }
</style>
</head>
<body>
  <header><h1 id="title"></h1></header>
  <div class="badges" id="badges"></div>
  <div class="meta-box meta-warning hidden" id="warning"></div>
  <div class="meta-box meta-reason hidden" id="reason"></div>
  <div class="meta-box meta-reason meta-path hidden" id="blocked-path"></div>
  <div class="detail-wrap">
    <div class="detail-bar">
      <span id="lasts"></span>
      <span id="stats"></span>
    </div>
    <pre id="detail" tabindex="0" role="region" aria-label="What it would do"></pre>
  </div>
  <footer>
    <button id="to-end" class="hidden" type="button">Scroll to the end to allow</button>
    <button id="deny" type="button">Don’t Allow</button>
    <button id="allow" type="button" disabled aria-describedby="to-end">Allow</button>
  </footer>
  <script nonce="${safeNonce}">
    (async () => {
      const api = window.approvalSheet;
      if (!api) return;
      const armed = new Promise((done) => api.onArmed(done));
      let data;
      try {
        data = await api.load();
      } catch {
        api.decide(false);
        return;
      }
      const byId = (id) => document.getElementById(id);
      byId("title").textContent = data.what;
      byId("lasts").textContent = data.lastsLabel;
      byId("stats").textContent = data.stats;
      byId("detail").textContent = data.detail;

      const badges = byId("badges");
      const addBadge = (text, caution = false) => {
        const el = document.createElement("span");
        el.className = caution ? "badge caution" : "badge";
        el.textContent = text;
        badges.appendChild(el);
      };
      if (data.tool) addBadge(data.tool);
      if (data.agentId) addBadge("Subagent");
      if (data.defaultToNo) addBadge("Elevated risk", true);
      if (!badges.childElementCount) badges.classList.add("hidden");

      if (data.warning) {
        const el = byId("warning");
        el.textContent = data.warning;
        el.classList.remove("hidden");
      }
      if (data.reason) {
        const el = byId("reason");
        el.textContent = data.reason;
        el.classList.remove("hidden");
      }
      if (data.blockedPath) {
        const el = byId("blocked-path");
        el.textContent = "Path outside workspace: " + data.blockedPath;
        el.classList.remove("hidden");
      }

      const denyBtn = byId("deny");
      const allowBtn = byId("allow");
      const toEndBtn = byId("to-end");
      const detail = byId("detail");
      let decided = false;
      const choose = (allow) => {
        if (decided) return;
        decided = true;
        api.decide(allow);
      };

      if (data.tooLarge) {
        allowBtn.classList.add("hidden");
        denyBtn.textContent = "OK";
      } else {
        if (data.defaultToNo) allowBtn.classList.add("danger");
        // The last line of a long command may be the one that matters, so its end has to have been there
        // to see. The button gets there too, for someone who listens to it instead.
        let isUp = false;
        let seen = false;
        const look = () => {
          const { scrollTop, clientHeight, scrollHeight } = detail;
          seen ||= clientHeight > 0 && scrollTop + clientHeight >= scrollHeight - 2;
          toEndBtn.classList.toggle("hidden", seen);
          if (seen) allowBtn.removeAttribute("aria-describedby");
          allowBtn.disabled = !(seen && isUp);
        };
        look();
        void armed.then(() => { isUp = true; look(); });
        detail.addEventListener("scroll", look);
        window.addEventListener("resize", look);
        toEndBtn.addEventListener("click", () => {
          detail.scrollTop = detail.scrollHeight;
          detail.focus();
          look();
        });
        allowBtn.addEventListener("click", () => {
          if (!allowBtn.disabled) choose(true);
        });
      }
      denyBtn.addEventListener("click", () => choose(false));
      denyBtn.focus();

      window.addEventListener("keydown", (event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          choose(false);
        } else if (event.key === "Enter" && document.activeElement !== allowBtn && document.activeElement !== toEndBtn) {
          // Never approve on an accidental Enter keypress unless Allow is explicitly focused.
          event.preventDefault();
          choose(false);
        }
      });
    })();
  </script>
</body>
</html>`;
}
