// What the agent does on a page in the app's own Browser: reads it, clicks, types and chooses, by role and
// name, as in the cloud computer's browser (vm/daemon/server.ts). It speaks Chromium's own debugging
// protocol, which reaches a page out of sight too. Its own small scripts run in a world apart, where the page
// can't have changed what they call. A click, words and Enter are events those scripts send to the thing
// itself, never a press at a place on the screen: a page could have put another site's frame there. Nor do
// they count as a person's doing, so they allow a page nothing more, then or later.
// ponytail: a site that takes only a hand's own clicks gets none. The person does that one.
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
/** It has nothing more to fetch once it asked for nothing this long, or this long between two steps of a list. */
const QUIET_MS = 100;
export const BETWEEN_MS = 50;
/** How long what was done on a page may take to lead to something. */
export const LEADS_MS = 500;
/** One that takes this long to say a word was at work, and may be about to ask for more. */
const BUSY_MS = 50;
/** How long a page that is not stuck may take for the smallest thing. */
const ANSWERS_MS = 1_000;
const WORDS = /^(Script|Stylesheet|XHR|Fetch)$/;

/** As in vm/daemon/hands.ts: the agent never types in these, nor reads a page with one filled in. */
const HINTS = ["password", "one-time-code", "cc-"];
const SECRET = [
  "input[type=password]",
  ...HINTS.map((hint) => `input[autocomplete*="${hint}" i]`),
  // One that the page's "show password" button turned into plain text.
  ...["name", "id"].map((where) => `input:is([type=text], :not([type]))[${where}*="passw" i]`),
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
  const says = (what: string, word: string) =>
    attributes.some(
      (value, i) => attributes[i - 1] === what && i % 2 === 1 && value.toLowerCase().includes(word),
    );
  return (
    nodeName === "INPUT" &&
    (HINTS.some((hint) => says("autocomplete", hint)) ||
      // One without a type is plain text too.
      ((says("type", "text") || !says("type", "")) &&
        (says("name", "passw") || says("id", "passw"))))
  );
}

/** All of the page as the agent reads it, or why it may not. */
export async function read(send: Send): Promise<string> {
  const nodes = await tree(send);
  // One that is gone by now throws, and the page is read again.
  const secrets = await Promise.all(filledIn(nodes).map((node) => isSecret(send, node)));
  if (secrets.includes(true))
    return "(not read: a password, code or card is filled in. Ask the person to finish that part themselves.)";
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
    off: this.matches(":disabled") || this.ariaDisabled === "true",
  };
}`;
/** Whether the keys go to it, or to what it is a part of. */
const HAS_KEYS = `const hasKeys = () => { const at = this.getRootNode().activeElement;
  return at === this || !!at?.isContentEditable && at.contains(this); };`;
const SENDS = `const sends = (Kind, type, more, to = this) => to.dispatchEvent(new Kind(type,
    { bubbles: true, cancelable: true, composed: true, view: window, ...more }));`;
/**
 * By the page's own document, as an editor hears of it: first asked, and left to it if it takes the words
 * itself. A page that moves the keys to a frame of another site then can't have the words typed there.
 */
const WRITE = `async function (text) {
  ${HAS_KEYS} ${SENDS}
  this.focus();
  if (this.select) this.select();
  else getSelection().selectAllChildren(this);
  // An editor learns what is selected a moment later.
  await new Promise((done) => setTimeout(done, 50));
  const inputType = text ? "insertText" : "deleteContentBackward";
  if (!sends(InputEvent, "beforeinput", { inputType, data: text || null })) return true;
  if (!hasKeys()) return false;
  document.execCommand(text ? "insertText" : "delete", false, text);
  return true;
}`;
/**
 * Enter, and what it does where the page leaves it alone: sends the form, or begins a line. After each key
 * the page gets to finish what it does about it, as with a person's.
 */
const ENTER = `async function () {
  ${HAS_KEYS} ${SENDS}
  const at = hasKeys() ? this.getRootNode().activeElement : this;
  const key = (type) => sends(KeyboardEvent, type, { key: "Enter", code: "Enter", keyCode: 13, which: 13 }, at);
  if (key("keydown") && (await 0, hasKeys()) && key("keypress") && (await 0, hasKeys())) {
    if (this.tagName !== "INPUT") {
      if (this.tagName === "TEXTAREA") document.execCommand("insertText", false, "\\n");
      else if (sends(InputEvent, "beforeinput", { inputType: "insertParagraph" }, at)) document.execCommand("insertParagraph");
    } else {
      // Chromium's own "change" comes as the keys leave: made here, it would come once more then. The page
      // isn't told that they leave, as with Enter they don't.
      const hush = (event) => event.stopImmediatePropagation();
      const moves = ["blur", "focusout", "focus", "focusin"];
      for (const type of moves) addEventListener(type, hush, true);
      this.blur();
      this.focus();
      for (const type of moves) removeEventListener(type, hush, true);
      // Not by the form's own lists and calls: a field can have their names.
      const form = this.form;
      const fields = [...this.getRootNode().querySelectorAll("input, button")].filter((one) => form && one.form === form);
      const button = fields.find((one) => /^(submit|image)$/.test(one.type));
      if (button) button.click();
      else if (fields.filter((one) => /^(text|search|tel|url|email|password|date|month|week|time|datetime-local|number)$/.test(one.type)).length === 1)
        HTMLFormElement.prototype.requestSubmit.call(form);
    }
  }
  key("keyup");
}`;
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
 * Clicks it, if a click there would land on it, on what stands in it or on the label that stands for it.
 * Between two events the page gets to finish what it does about the first, as with a person's.
 */
const CLICK = `async function (x, y) {
  ${SENDS}
  const root = this.getRootNode();
  const hit = root.elementFromPoint(x, y);
  // The words in a web component's button are the page's, not the component's: found as the whole of it, or
  // as an element of the page's that has a slot there.
  const at = hit && hit === root.host ? this : hit;
  const within = (one) => !!one && (one === this || within(one.assignedSlot ?? one.parentNode ?? one.host));
  if (!at || !(within(at) || at.contains(this) && at.childElementCount === 1 || at.closest("label")?.control === this))
    return false;
  const mouse = (Kind, type, buttons) => sends(Kind, type,
    { clientX: x, clientY: y, detail: 1, buttons, pointerId: 1, pointerType: "mouse", isPrimary: true }, at);
  // A page that calls off the first gets none of the mouse's own but the click.
  const goes = mouse(PointerEvent, "pointerdown", 1);
  await 0;
  if (goes && mouse(MouseEvent, "mousedown", 1)) this.focus({ preventScroll: true });
  await 0;
  mouse(PointerEvent, "pointerup", 0);
  if (goes) mouse(MouseEvent, "mouseup", 0);
  await 0;
  mouse(PointerEvent, "click", 0);
  return true;
}`;

type What = Record<"list" | "file" | "secret" | "writes" | "picks" | "off", boolean> & {
  address: string;
};

/**
 * Clicks, types or chooses, only while the page is on the site the person said yes to, and `stays` the one it
 * was asked for: looked at again on the thing itself, since the page may have moved on.
 */
export async function act(
  send: Send,
  wanted: Act,
  address: () => string,
  stays: (here: string) => boolean,
) {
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
      awaitPromise: true,
    });
    if (exceptionDetails) throw new Refused(MOVED);
    return result.value as Value;
  };
  const what = await on<What>(WHAT);
  same(what.address);
  if (!stays(what.address)) throw new Refused(MOVED);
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
    if (wanted.enter) await on(ENTER).catch(left);
  } else {
    if (what.list)
      throw new Refused("It is a list: choose in it with select, by the choice’s name.");
    if (what.file) throw new Refused("Files are the person’s to add. Ask them to do that part.");
    await click(send, backendNodeId, on);
  }
}

/** A page that made way for the next one before it could say so was clicked all the same. */
const left = (error: Error) => {
  if (!error.message.startsWith("Inspected target navigated")) throw error;
  return true;
};

const MOVED = "The page moved on. Look at it again.";
const TOOK = "The page took the keys away from it. Look at the page again.";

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
    // What opens under a mouse does so.
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    if (await on(CLICK, x, y).catch(left)) return;
  }
  throw new Refused("It is hidden, or something lies over it. Look at the page again.");
}

/**
 * To the end of what is there, which is when a page fetches more: of the page itself, or of the box in the
 * middle of it that rolls.
 */
const DOWN = `(() => {
  const page = document.scrollingElement;
  const ends = (one) => one.scrollTop + one.clientHeight >= one.scrollHeight - 1;
  const rolls = (one) => /auto|scroll/.test(getComputedStyle(one).overflowY) && one.scrollHeight > one.clientHeight;
  let box = !page || ends(page) ? document.elementFromPoint(innerWidth / 2, innerHeight / 2) : page;
  while (box && box !== page && !rolls(box)) box = box.parentElement;
  box?.scrollTo({ top: box.scrollHeight, behavior: "instant" });
})()`;
export const scrollDown = async (send: Send) =>
  send("Runtime.evaluate", { expression: DOWN, contextId: await apart(send) });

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
 * Holds a page for one step of the agent's: `work` gets the way to speak to it; `settled`, which waits for
 * the page to come and to fill in, or just long enough `between` two steps, and says when another one came since
 * this began, or 0; and `leaves`, which says whether one came or is on its way. `goes` sends it somewhere first, once all is listened to.
 * Stopped, all of it ends at once. The page is let go of after, so nothing of this is left on it when the
 * person uses it.
 */
export async function onPage<Got>(
  page: WebContents,
  stopped: AbortSignal,
  goes: (() => Promise<unknown>) | undefined,
  work: (
    send: Send,
    settled: (between?: number) => Promise<number>,
    leaves: () => boolean,
  ) => Promise<Got>,
): Promise<Got> {
  const { debugger: wire } = page;
  const fetching = new Set<unknown>();
  let lastFetch = 0;
  /** Another page was asked for, and has not come yet. */
  let left = !!goes;
  /** When another page last came. */
  let another = 0;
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
  // Chromium's own words: a page asks for a file only as a person clicks. Any page can say them too, so
  // another site's frame is not listened to.
  const says = ({ message, frame }: { message: string; frame: unknown }) => {
    if (frame === page.mainFrame && message.startsWith("File chooser dialog can only be shown"))
      failed ??= new Refused(UPLOAD);
  };
  const starts = (details: { isMainFrame: boolean; isSameDocument: boolean }) => {
    if (details.isMainFrame && !details.isSameDocument) left = true;
  };
  const comes = () => {
    [left, another] = [false, Date.now()];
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
  const settled = async (between?: number) => {
    const quiet = between ?? QUIET_MS;
    const pause = () => Promise.race([wait(25), over]);
    const late = Date.now() + COMES_MS;
    // What shows first on a page that stays may be no more than a clock, a hint or "Saving".
    const leads = between === undefined ? Date.now() + LEADS_MS : 0;
    lastFetch = Date.now();
    let full = lastFetch + FILLS_MS;
    let wasBusy = false;
    // What was clicked needs a moment to lead somewhere, and what came may lead on.
    await pause();
    for (; ; await pause()) {
      if (failed) throw failed;
      // Nothing came: it is another place on the same page, or a download, which takes a moment to say so.
      if (left && !page.isLoadingMainFrame())
        [left, lastFetch] = [false, Date.now() + LEADS_MS - quiet];
      if (!left && page.isCrashed()) throw new Refused(GONE);
      if (left) {
        if (Date.now() > late) throw new DOMException("", "TimeoutError");
        full = Date.now() + FILLS_MS;
      } else if (Date.now() > full) {
        // What has not come by now holds up no later step either.
        fetching.clear();
        return another;
      } else if (
        fetching.size === 0 &&
        Date.now() - lastFetch >= quiet &&
        (another > 0 || Date.now() >= leads)
      ) {
        const asked = Date.now();
        // One that is on its way to another page has no answer, and is waited for above.
        const said = await send("Runtime.evaluate", { expression: "0" }).catch(() => undefined);
        // Once: some are never done.
        if (!wasBusy && Date.now() - asked > BUSY_MS) [wasBusy, lastFetch] = [true, Date.now()];
        else if (said && !left && !failed) return another;
      }
    }
  };

  stopped.throwIfAborted();
  wire.attach("1.3");
  wire.on("message", hear);
  page.on("did-start-navigation", starts);
  page.on("dom-ready", comes);
  page.on("did-fail-load", fails);
  page.on("render-process-gone", gone);
  page.on("console-message", says);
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
    return await work(send, settled, () => left || another > 0);
  } finally {
    stopped.removeEventListener("abort", stop);
    if (!page.isDestroyed()) {
      page.off("did-start-navigation", starts);
      page.off("dom-ready", comes);
      page.off("did-fail-load", fails);
      page.off("render-process-gone", gone);
      page.off("console-message", says);
      wire.off("message", hear);
      if (wire.isAttached()) wire.detach();
    }
  }
}
