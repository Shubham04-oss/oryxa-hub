// What the agent does on a page in the app's own Browser: reads it, clicks, types and chooses, by role and
// name, as in the cloud computer's browser (vm/daemon/server.ts). It speaks Chromium's own debugging
// protocol, so a click is a real one, and a page out of sight takes it too. Its own small scripts run in a
// world apart, where the page can't have changed what they call.
import { setTimeout as wait } from "node:timers/promises";
import type { WebContents } from "electron";
import type { Act } from "../../agent/lib/mac-link.ts";
import { type AxNode, filledIn, isDots, pageText, things } from "./page-text.ts";

/** One command of the protocol, as Electron's `debugger.sendCommand` takes it. */
export type Send = <Answer = Record<string, unknown>>(
  method: string,
  params?: Record<string, unknown>,
) => Promise<Answer>;

/** The agent asked for what it may not have, or what is not there. In words of ours: none of the page's. */
export class Refused extends Error {
  override name = "Refused";
}

/** How long a thing that is not there yet may take. */
const APPEARS_MS = 2_000;
/** How long a page may take to come, and then to fetch the rest of itself. */
const COMES_MS = 20_000;
const FILLS_MS = 3_000;
/** It has nothing more to fetch once it asked for nothing this long. */
const QUIET_MS = 500;
/** How long a page that is not stuck may take for the smallest thing. */
const ANSWERS_MS = 1_000;
const WORDS = /^(Script|Stylesheet|XHR|Fetch)$/;

/** As in vm/daemon/server.ts: the agent never types in these, nor reads a page with one filled in. */
const HINTS = ["password", "one-time-code", "cc-"];
const SECRET = [
  "input[type=password]",
  ...HINTS.map((hint) => `input[autocomplete*="${hint}" i]`),
].join(", ");

/** A page's site as a person says it, as agent/lib/browser.ts has it. */
export function site(address: string): string {
  try {
    const url = new URL(address.includes("://") ? address : `https://${address}`);
    return /^https?:$/.test(url.protocol) ? url.host.replace(/^www\./, "") : "";
  } catch {
    return "";
  }
}

const tree = async (send: Send) =>
  (await send<{ nodes: AxNode[] }>("Accessibility.getFullAXTree")).nodes;

/** The page's own world apart, by its number. */
async function apart(send: Send): Promise<number> {
  const { frameTree } = await send<{ frameTree: { frame: { id: string } } }>("Page.getFrameTree");
  const { executionContextId } = await send<{ executionContextId: number }>(
    "Page.createIsolatedWorld",
    { frameId: frameTree.frame.id, worldName: "oryxa" },
  );
  return executionContextId;
}

type Result = { result: { value?: unknown }; exceptionDetails?: unknown };

/** Whether a password, a code or a card is filled in there: asked of the browser, as a page can hide a field. */
async function isSecret(send: Send, node: AxNode): Promise<boolean> {
  if (isDots(node)) return true;
  const { backendDOMNodeId: backendNodeId } = node;
  if (!backendNodeId) return false;
  const { node: field } = await send<{ node: { nodeName: string; attributes?: string[] } }>(
    "DOM.describeNode",
    { backendNodeId },
  );
  const { nodeName, attributes = [] } = field;
  const at = attributes.findIndex((name, i) => i % 2 === 0 && name === "autocomplete");
  const hint = at < 0 ? "" : (attributes[at + 1] ?? "").toLowerCase();
  return nodeName === "INPUT" && HINTS.some((secret) => hint.includes(secret));
}

export async function read(send: Send): Promise<{ text: string; truncated: boolean }> {
  const nodes = await tree(send);
  // One that is gone by now throws, and the page is read again.
  const secrets = await Promise.all(filledIn(nodes).map((node) => isSecret(send, node)));
  if (secrets.includes(true))
    return {
      text: "(not read: a password, code or card is filled in. Ask the person to finish that part themselves.)",
      truncated: false,
    };
  return pageText(nodes);
}

/** The one thing the agent named. */
async function named(send: Send, { role, name, nth }: Act): Promise<AxNode> {
  let found: AxNode[] = [];
  for (const end = Date.now() + APPEARS_MS; ; await wait(100)) {
    found = things(await tree(send), role, name);
    if (found.length > 0 || Date.now() > end) break;
  }
  if (found.length === 0)
    throw new Refused("The page has nothing with that role and name. Look at it again.");
  if (found.length > 1 && !nth)
    throw new Refused(`There are ${found.length} of them. Say which with nth: 1 is the first.`);
  const one = found[(nth ?? 1) - 1];
  if (!one) throw new Refused(`There are only ${found.length} of them.`);
  return one;
}

// Each of these runs in the page, in the world apart, with the thing as `this`.
const WHAT = `function () {
  const field = this.matches("input, textarea") || this.isContentEditable;
  return {
    address: this.ownerDocument.location.href,
    list: this.tagName === "SELECT",
    file: this.type === "file",
    secret: this.matches(${JSON.stringify(SECRET)}),
    writes: field && !this.disabled && !this.readOnly && !/^(button|submit|reset|checkbox|radio|file|image|range|hidden)$/.test(this.type),
    picks: this.tagName === "INPUT" && /^(date|month|week|time|datetime-local|color|range)$/.test(this.type),
    off: !!this.disabled || this.ariaDisabled === "true",
  };
}`;
/** Whether the keys go to it, or to what it is a part of. */
const HAS_KEYS = `const hasKeys = () => { const at = this.getRootNode().activeElement;
  return at === this || !!at?.isContentEditable && at.contains(this); };`;
/**
 * In one go, and by the page's own document: a page that moves the keys to a frame of another site then
 * can't have the words typed there.
 */
const WRITE = `function (text) {
  ${HAS_KEYS}
  this.focus();
  if (this.select) this.select();
  else this.ownerDocument.getSelection().selectAllChildren(this);
  if (!hasKeys()) return false;
  if (text) this.ownerDocument.execCommand("insertText", false, text);
  else this.ownerDocument.execCommand("delete");
  return true;
}`;
const KEEPS = `function () { ${HAS_KEYS} return hasKeys(); }`;
const CHANGED = `this.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
  this.dispatchEvent(new Event("change", { bubbles: true }));`;
const PICK = `function (value) {
  this.focus();
  this.value = value;
  if (this.value !== value) return false;
  ${CHANGED}
  return true;
}`;
const CHOOSE = `function (label) {
  const plain = (words) => words.replace(/\\s+/g, " ").trim();
  const option = [...this.options].find((one) => !one.disabled && plain(one.label) === plain(label));
  if (!option) return false;
  this.focus();
  if (!this.multiple) this.value = option.value;
  option.selected = true;
  ${CHANGED}
  return true;
}`;
/**
 * Whether a click there lands on it, or on the label that stands for it. Then hears of the next press, by
 * the first event there is of one: a page can call off those that follow.
 */
const LANDS = `function (x, y) {
  globalThis.pressed = false;
  addEventListener("pointerdown", () => { pressed = true }, { capture: true, once: true });
  const at = this.getRootNode().elementFromPoint(x, y);
  return !!at && (this.contains(at) || at.contains(this) && at.childElementCount === 1 || at.closest("label")?.control === this);
}`;

type What = Record<"list" | "file" | "secret" | "writes" | "picks" | "off", boolean> & {
  address: string;
};

/**
 * Clicks, types or chooses, only while the page is on the site the person said yes to: looked at again on
 * the thing itself, since the page may have moved on.
 */
export async function act(send: Send, wanted: Act, address: () => string): Promise<void> {
  const same = (here: string) => {
    if (!site(here)) throw new Refused("The browser is not on a web page. Open one first.");
    if (site(here) !== site(wanted.site))
      throw new Refused(
        "The page is on another site than the one you named. Look at it, and name the site it is on.",
      );
  };
  same(address());
  const { backendDOMNodeId: backendNodeId } = await named(send, wanted);
  const { object } = await send<{ object: { objectId?: string } }>("DOM.resolveNode", {
    backendNodeId,
    executionContextId: await apart(send),
  });
  const { objectId } = object;
  const on = async <Value = unknown>(functionDeclaration: string, ...given: unknown[]) => {
    const { result, exceptionDetails } = await send<Result>("Runtime.callFunctionOn", {
      objectId,
      functionDeclaration,
      arguments: given.map((value) => ({ value })),
      returnByValue: true,
    });
    if (exceptionDetails) throw new Refused("The page moved on. Look at it again.");
    return result.value as Value;
  };
  const what = await on<What>(WHAT);
  same(what.address);
  if (what.off) throw new Refused("It can’t be used now: it is off on the page.");

  const text = wanted.text ?? "";
  if (wanted.action === "select") {
    if (!what.list)
      throw new Refused("It is no plain list. Click it, look, and click the choice in it.");
    if (!(await on(CHOOSE, text)))
      throw new Refused("It has no such choice. Look at the page again.");
  } else if (wanted.action === "type") {
    if (what.secret)
      throw new Refused(
        "Never type a password, a code or a card. Ask the person to do that part themselves.",
      );
    if (what.picks) {
      if (!(await on(PICK, text)))
        throw new Refused("It does not take that. A date is 2026-01-31, and a time 14:30.");
    } else {
      if (!what.writes) throw new Refused("Nothing can be typed there.");
      if (!(await on(WRITE, text))) throw new Refused(TOOK);
    }
    if (wanted.enter) {
      if (!(await on(KEEPS))) throw new Refused(TOOK);
      await press(send, "Enter", 13, "\r");
    }
  } else {
    if (what.list)
      throw new Refused("It is a list: choose in it with select, by the choice’s name.");
    if (what.file) throw new Refused("Files are the person’s to add. Ask them to do that part.");
    await click(send, backendNodeId, on);
  }
}

const TOOK = "The page took the keys away from it. Look at the page again.";

async function press(send: Send, key: string, code: number, text: string) {
  const down = { key, code: key, windowsVirtualKeyCode: code };
  await send("Input.dispatchKeyEvent", { type: "keyDown", ...down, text });
  await send("Input.dispatchKeyEvent", { type: "keyUp", ...down });
}

async function click(
  send: Send,
  backendNodeId: number | undefined,
  on: <Value>(run: string, ...given: unknown[]) => Promise<Value>,
) {
  await send("DOM.scrollIntoViewIfNeeded", { backendNodeId }).catch(() => {});
  const { quads } = await send<{ quads: number[][] }>("DOM.getContentQuads", {
    backendNodeId,
  }).catch(() => ({ quads: [] as number[][] }));
  for (const [x1 = 0, y1 = 0, , , x3 = 0, y3 = 0] of quads) {
    const [x, y] = [(x1 + x3) / 2, (y1 + y3) / 2];
    if (!(await on(LANDS, x, y))) continue;
    const at = { x, y, button: "left", clickCount: 1 };
    await send("Input.dispatchMouseEvent", { ...at, type: "mouseMoved", button: "none" });
    // The page may have put something there as the mouse came.
    if (!(await on(LANDS, x, y))) break;
    await send("Input.dispatchMouseEvent", { ...at, type: "mousePressed" });
    // Or a frame of another site as it was pressed: let go elsewhere, that is no click. A page that is gone
    // by now has no frames left.
    const ours = await on("function () { return pressed; }").catch(() => true);
    const away = { x: -1, y: -1 };
    await send("Input.dispatchMouseEvent", { ...at, ...(!ours && away), type: "mouseReleased" });
    if (!ours) break;
    return;
  }
  throw new Refused("It is hidden, or something lies over it. Look at the page again.");
}

/**
 * Uses up what a click allows a page to do for some seconds after it, such as ask for a file: that would
 * look like the person's own doing by then. Asking for the full screen does, and is refused (browser.ts).
 */
async function spend(page: WebContents) {
  const { debugger: wire } = page;
  const used = apart((method, params) => wire.sendCommand(method, params)).then((contextId) =>
    wire.sendCommand("Runtime.evaluate", {
      contextId,
      expression: `if (navigator.userActivation.isActive) document.documentElement.requestFullscreen().catch(() => {}); 0`,
    }),
  );
  await Promise.race([used.catch(() => undefined), wait(ANSWERS_MS)]);
}

/** Whether the page still answers: one that is busy with itself holds up every step after. */
export const answers = (page: WebContents): Promise<boolean> =>
  Promise.race([
    page.mainFrame.executeJavaScript("0").then(
      () => true,
      () => false,
    ),
    wait(ANSWERS_MS).then(() => false),
  ]);

/** What a page did that is the person's to finish, so the agent is told instead of the Mac asking them. */
export const DOWNLOAD = "That is a file to download, which is the person’s to do. Ask them to.";
const UPLOAD = "It asks for a file, which is the person’s to add. Ask them to do that part.";
export const GONE = "Your page in the app’s Browser has closed since. Open it again.";

/**
 * Holds a page for one step of the agent's: `work` gets the way to speak to it, and `settled`, which
 * waits for the page to come and to fill in. `goes` sends it somewhere first, once all is listened to.
 * Stopped, all of it ends at once. The page is let go of after, so nothing of this is left on it when the
 * person uses it.
 */
export async function onPage<Got>(
  page: WebContents,
  stopped: AbortSignal,
  goes: (() => Promise<unknown>) | undefined,
  work: (send: Send, settled: () => Promise<void>) => Promise<Got>,
): Promise<Got> {
  const { debugger: wire } = page;
  const fetching = new Set<unknown>();
  let lastFetch = 0;
  /** Another page was asked for, and has not come yet. */
  let left = !!goes;
  let failed: Error | undefined;
  type Heard = { requestId?: string; type?: string };
  const hear = (_event: unknown, method: string, { requestId, type = "" }: Heard) => {
    if (method === "Page.fileChooserOpened") failed ??= new Refused(UPLOAD);
    // Only what can bring words, or hide them: not the pictures, the ads' frames and the counters.
    if (method === "Network.requestWillBeSent" && WORDS.test(type)) fetching.add(requestId);
    else if (method === "Network.loadingFinished" || method === "Network.loadingFailed") {
      if (!fetching.delete(requestId)) return;
    } else return;
    lastFetch = Date.now();
  };
  const leaves = (details: { isMainFrame: boolean; isSameDocument: boolean }) => {
    if (details.isMainFrame && !details.isSameDocument) left = true;
  };
  const comes = () => {
    left = false;
  };
  const fails = (_event: unknown, code: number, words: string, _url: string, isMain: boolean) => {
    // -3: another page took its place, or it became a download.
    if (isMain && code !== -3) failed = new Error(`net::${words}`);
  };
  let cut = (_why: unknown) => {};
  const over = new Promise<never>((_, reject) => {
    cut = reject;
  });
  over.catch(() => undefined);
  const stop = () => cut(stopped.reason);
  // What it was asked is never answered then. One that is leaving gets a new process for the next page.
  const gone = () => {
    if (!left) cut(new Refused(GONE));
  };
  const send = ((method, params) => {
    stopped.throwIfAborted();
    return Promise.race([wire.sendCommand(method, params), over]);
  }) as Send;
  const settled = async () => {
    const pause = () => Promise.race([wait(50), over]);
    const late = Date.now() + COMES_MS;
    lastFetch = Date.now();
    let full = lastFetch + FILLS_MS;
    // What was clicked needs a moment to lead somewhere, and what came may lead on.
    await pause();
    for (; ; await pause()) {
      if (failed) throw failed;
      // Nothing came: it is another place on the same page, or a download, which takes a moment to say so.
      if (left && !page.isLoadingMainFrame()) [left, lastFetch] = [false, Date.now()];
      if (!left && page.isCrashed()) throw new Refused(GONE);
      if (left) {
        if (Date.now() > late) throw new DOMException("", "TimeoutError");
        full = Date.now() + FILLS_MS;
      } else if (Date.now() > full || (fetching.size === 0 && Date.now() - lastFetch >= QUIET_MS))
        return;
    }
  };

  stopped.throwIfAborted();
  wire.attach("1.3");
  wire.on("message", hear);
  page.on("did-start-navigation", leaves);
  page.on("dom-ready", comes);
  page.on("did-fail-load", fails);
  page.on("render-process-gone", gone);
  stopped.addEventListener("abort", stop, { once: true });
  try {
    const ready = Promise.all([
      send("Page.enable"),
      send("Network.enable"),
      // Else the Mac's own dialog would open over whatever the person is doing.
      send("Page.setInterceptFileChooserDialog", { enabled: true }),
      // The page thinks it has the keys, which stay with the person.
      send("Emulation.setFocusEmulationEnabled", { enabled: true }),
      // Printing would hold the page, and ask the person how.
      send("Page.addScriptToEvaluateOnNewDocument", { source: "window.print = () => {}" }),
    ]);
    if (goes) {
      // The page that is there may be stuck, and is about to go.
      await Promise.race([ready.catch(() => undefined), wait(ANSWERS_MS), over]);
      void goes();
    } else await ready;
    return await work(send, settled);
  } finally {
    stopped.removeEventListener("abort", stop);
    if (!page.isDestroyed() && !page.isCrashed()) await spend(page);
    if (!page.isDestroyed()) {
      page.off("did-start-navigation", leaves);
      page.off("dom-ready", comes);
      page.off("did-fail-load", fails);
      page.off("render-process-gone", gone);
      wire.off("message", hear);
      if (wire.isAttached()) wire.detach();
    }
  }
}
