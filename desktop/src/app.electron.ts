// The whole app in a real Electron, as it is built, against a stand-in for the hub and its web app:
// `pnpm test:app`. The window, its look, the menus and the small window under the menu bar's icon. What
// only macOS has (the menu bar, its menus on screen, notifications) is stood in for here and asked what
// it was given; docs/mac-release.md has what is left to look at on a Mac. `SHOTS=folder` keeps pictures.
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import {
  app,
  BrowserWindow,
  dialog,
  globalShortcut,
  Menu,
  type MenuItem,
  Notification,
  nativeTheme,
  session,
  shell,
  Tray,
} from "electron";
import { showApprovalSheet } from "./approval-sheet.ts";
import { tempFolder } from "./test-kit.ts";

// ---- The hub: a page for every address, which writes down what it hears, and the Mac's line.

const PAGE = `<!doctype html><title>App</title><meta name="color-scheme" content="light dark">
<style>body { margin: 0; background: transparent; user-select: none; font: 14px sans-serif }
  main { margin: 48px 8px 8px 236px; height: 700px; border-radius: 18px; background: light-dark(#f5f5f6, #1b1b1e) }
  p { margin: 0; padding: 30px; height: 20px } #words { user-select: text }
  [data-full] nav { padding-left: 0 } nav { position: absolute; top: 14px; left: 18px; padding-left: 70px }</style>
<nav>Home</nav><main><p id=plain>A heading</p><p id=words>Some words to copy</p>
<p><input id=field value="a field"></p><p><a id=out href="https://example.com/">Elsewhere</a></p></main>
<script>const heard = []; let takes = false;
  for (const what of ["navigate", "new-chat", "search", "tab", "close-tab", "toggle-sidebar", "address"])
    addEventListener("oryxa-hub:" + what, (event) => { heard.push([what, event.detail]); if (takes) event.preventDefault() })
</script>`;
/** As the web app goes to Sign in, once it has asked who is there. Its router says where it is before that. */
const ASKS = `<script>history.replaceState(null, "", location.href);
  setTimeout(() => history.replaceState(null, "", "/sign-in?returnTo=%2F"), 400)</script>`;
/** 484 high, as the drawn one. */
const BAR = `<!doctype html><title>Bar</title><meta name="color-scheme" content="light dark">
<style>body { margin: 0; height: 484px; background: light-dark(#f6f6f8db, #2b2b2fdb); font: 600 23px sans-serif }
  h1 { font: inherit; margin: 0; padding: 26px 20px } input { margin: 0 20px }</style>
<h1>Two things need you.</h1><input id=ask autofocus placeholder="What do you need?">
<script>const heard = [];
  addEventListener("oryxa-hub:notice-picture", ({ detail: { kind, agent, done } }) => { heard.push([kind, agent]); done() });
  if (!location.search) thisMac.menuBar.fit(document.body.offsetHeight)</script>`;
const asked: { path: string; method?: string; key?: string; can: unknown[] }[] = [];
let line: ServerResponse | undefined;
/** The web app is one from before the small window: it has no such page, and shows its own. */
let isOld = false;
/** What becomes of a request: the network is gone, or only what is before the web app is there. */
let hubIs: "there" | "away" | "down" = "away";
/** The web app has nobody in. */
let isOut = true;
/** What the hub says of how things stand. */
let frame: object = {};
let person = "ada";
function answer(request: IncomingMessage, out: ServerResponse) {
  const path = new URL(request.url ?? "/", "http://x").pathname;
  if (hubIs === "away") return void request.socket.destroy();
  if (hubIs === "down") return out.writeHead(503).end("<h1>503</h1>");
  const { headers, method } = request;
  const can = ["can", "browse", "reminder", "files", "only"].map(
    (what) => headers[`x-oryxa-${what}`],
  );
  asked.push({ path, method, key: headers["x-oryxa-mac"] as string, can });
  if (path === "/eve/v1/hub/mac/link") {
    if (!request.headers.cookie?.includes("__Host-hub_session")) return out.writeHead(401).end();
    line = out;
    out.writeHead(200, { "content-type": "text/event-stream", "x-oryxa-person": person });
    return void out.write(": ping\n\n");
  }
  if (path === "/eve/v1/hub/frame") return out.end(JSON.stringify(frame));
  if (path.startsWith("/eve/")) return out.end("{}");
  out.setHeader("content-type", "text/html");
  out.end(path === "/menu-bar" && !isOld ? BAR : isOut ? PAGE + ASKS : PAGE);
}

// ---- The Mac: what this machine has not, and what a test has to see.

let tray: Tray | undefined;
/** All that the menu bar's icon said, one after the other. */
const states: string[] = [];
/** The menu that is on screen, and how it closes: on one of its lines, or on none. */
let shown: { menu: Menu; at: { x?: number; y?: number }; close: (pick?: MenuItem) => void } | null =
  null;
/** The Dock's own. */
let dock: Menu | undefined;
/** How large the windows were as they showed, and whenever that changed. */
const sizes = new Set<string>();
const notices: Notification[] = [];
const outside: string[] = [];
let shortcut = () => {};
const labels = () =>
  shown?.menu.items.flatMap(({ type, label }) => (type === "separator" ? [] : label));

function standIn() {
  Object.defineProperty(app, "dock", {
    value: {
      setMenu(menu: Menu) {
        dock = menu;
      },
      bounce() {},
    },
  });
  app.on("browser-window-created", (_event, win) => {
    const note = () => sizes.add(win.getSize().join());
    win.on("show", note).on("resize", note);
  });
  const say = Tray.prototype.setToolTip;
  Object.assign(Tray.prototype, {
    setToolTip(this: Tray, words: string) {
      tray = this;
      states.push(words);
      say.call(this, words);
    },
    setIgnoreDoubleClickEvents() {},
    popUpContextMenu(menu: Menu) {
      shown = { menu, at: {}, close: () => {} };
    },
  });
  Menu.prototype.popup = function popup(options = {}) {
    const close = (pick?: MenuItem) => {
      shown = null;
      pick?.click();
      options.callback?.();
    };
    shown = { menu: this, at: { x: options.x, y: options.y }, close };
  };
  globalShortcut.register = ((_keys: string, act: () => void) => {
    shortcut = act;
    return true;
  }) as typeof globalShortcut.register;
  Notification.isSupported = () => true;
  Notification.prototype.show = function show() {
    notices.push(this);
  };
  shell.openExternal = async (url) => void outside.push(url);
}

// ---- The checks

const failures: string[] = [];
async function check(what: string, holds: () => Promise<void>) {
  try {
    await Promise.race([
      holds(),
      wait(20_000, undefined, { ref: false }).then(() => assert.fail("took too long")),
    ]);
    console.log(`ok    ${what}`);
  } catch (error) {
    failures.push(what);
    console.log(`FAIL  ${what}\n${error instanceof Error ? error.message : error}`);
  }
}
async function until(is: () => unknown, what = "") {
  for (let tries = 0; tries < 160; tries++) {
    if (await is()) return;
    await wait(50);
  }
  assert.fail(`never: ${what || is}`);
}
async function shoot(win: BrowserWindow, name: string) {
  const folder = process.env.SHOTS;
  if (!folder) return;
  mkdirSync(folder, { recursive: true });
  await wait(200);
  writeFileSync(join(folder, `${name}.png`), (await win.webContents.capturePage()).toPNG());
}

/** The small one is there before anyone has seen it, and lies over every other. */
const windows = () => BrowserWindow.getAllWindows();
const isSmall = (win: BrowserWindow) => win.isAlwaysOnTop();
const big = () => {
  const found = windows().find((win) => !isSmall(win));
  assert.ok(found, "the app's window");
  return found;
};
const small = () => {
  const found = windows().find(isSmall);
  assert.ok(found, "the small window");
  return found;
};
const run = (win: BrowserWindow, script: string) => win.webContents.executeJavaScript(script);
/** What a call of the bridge comes to: its answer, or that it was refused, and in which words. */
const said = (win: BrowserWindow, call: string) =>
  run(win, `thisMac.${call}.then((all) => all ?? null, (error) => "refused: " + error.message)`);
const press = (label: string) => {
  const all = (Menu.getApplicationMenu()?.items ?? []).flatMap(
    ({ submenu }) => submenu?.items ?? [],
  );
  const item = all.find((one) => one.label === label);
  assert.ok(item, label);
  item.click();
};
const heard = (win = big()): Promise<unknown[]> => run(win, "heard.splice(0)");
/** What the page hears next. */
async function hears(what: string, win = big()) {
  const all: unknown[] = [];
  await until(async () => all.push(...(await heard(win))) > 0, `it hears of ${what}`);
  return all;
}

async function checks(origin: string, data: string) {
  await until(() => windows().some((win) => win.isVisible()), "the window");
  const words = () => run(big(), "document.body.innerText.replace(/\\s+/g, ' ')");
  const at = () => new URL(big().webContents.getURL()).pathname;
  /** The page goes elsewhere by itself, as the web app does. */
  const moves = (path: string) => run(big(), `history.pushState(null, "", "${path}")`);

  await check("started without a network it says so, and is there by itself after", async () => {
    const win = big();
    await until(async () => (await words()).includes("No answer"), "its own page");
    assert.match(await words(), /Cannot reach the hub\. Oryxa tries again by itself\. Try again$/);
    assert.deepEqual([...sizes], ["920,680"], "nobody is in, so it is Sign in's window");
    await shoot(win, "no-answer-dark");
    nativeTheme.themeSource = "light";
    await shoot(win, "no-answer-light");
    nativeTheme.themeSource = "dark";
    const loaded = () => once(win.webContents, "did-navigate");
    // It can be pressed by the keyboard alone, and says the same while nothing is there.
    for (const press of ["Tab", "Return"]) {
      const again = press === "Return" && loaded();
      for (const type of ["keyDown", "char", "keyUp"] as const)
        win.webContents.sendInputEvent({ type, keyCode: press });
      await wait(100);
      await again;
    }
    await until(async () => (await words()).includes("No answer"), "still");
    // What is before the web app answers, and not the web app.
    hubIs = "down";
    press("Reload");
    await loaded();
    await until(async () => (await words()).includes("No answer"), "and still");
    hubIs = "there";
    await until(async () => (await words()).includes("A heading"), "the web app");
  });

  await check(
    "signed out, it is Sign in's window from the start, and waits for a code",
    async () => {
      const win = big();
      await until(() => at() === "/sign-in", "Sign in");
      assert.deepEqual([...sizes], ["920,680"]);
      assert.equal(win.isResizable(), false);
      await heard();
      for (const label of ["Main Chat", "Home", "Inbox", "Settings…"]) press(label);
      dock?.items[0]?.click();
      tray?.emit("right-click", {}, {});
      for (const label of ["Main chat", "Settings"])
        shown?.menu.items.find((one) => one.label === label)?.click();
      shown = null;
      await wait(300);
      assert.deepEqual([await heard(), at()], [[], "/sign-in"]);
      // A link that somebody was sent is theirs to follow at any time.
      app.emit("open-url", { preventDefault() {} }, "oryxa://invite?token=x1");
      assert.deepEqual(await hears("the link"), [["navigate", "/invite?token=x1"]]);
    },
  );

  await check("signed out, the icon and the shortcut lead to the app's window", async () => {
    let raised = 0;
    const win = big();
    const { show } = win;
    win.show = () => void raised++;
    tray?.emit("click", {}, {});
    shortcut();
    await wait(200);
    assert.deepEqual([raised, windows().length], [2, 1]);
    tray?.emit("right-click", {}, {});
    assert.equal(labels()?.[0], "Oryxa Hub — Signed out");
    shown = null;
    win.show = show;
  });

  const signIn = () =>
    session.defaultSession.cookies.set({
      ...{ url: origin, name: "__Host-hub_session", value: "x", path: "/", secure: true },
      ...{ httpOnly: true, sameSite: "strict" as const },
    });

  await check(
    "once they are in, the window opens as the design has it, and says how it stands",
    async () => {
      const win = big();
      isOut = false;
      await signIn();
      await moves("/");
      await until(() => win.getSize()[0] === 1280, "the app's own size");
      assert.deepEqual(win.getSize(), [1280, 820]);
      assert.equal(win.isResizable(), true);
      assert.deepEqual(win.getMinimumSize(), [380, 480]);
      assert.match(win.webContents.getUserAgent(), / OryxaHubMac\/\d/);
      const marks = () => run(win, "document.documentElement.getAttributeNames().join()");
      Object.assign(win, { isFocused: () => true });
      win.emit("focus");
      await until(async () => (await marks()) === "", "in front");
      Object.assign(win, { isFocused: () => false });
      win.emit("blur");
      await until(async () => (await marks()) === "data-behind", "behind");
      // Only its page lost the keys, to the Browser's over it, and took that for the window.
      Object.assign(win, { isFocused: () => true });
      win.webContents.emit("blur");
      await until(async () => (await marks()) === "", "in front, with another page at the keys");
      Object.assign(win, { isFullScreen: () => true });
      win.emit("enter-full-screen");
      await until(async () => (await marks()) === "data-full", "in full screen");
      // A page that is loaded anew is told by itself.
      win.webContents.reload();
      await until(async () => (await marks()) === "data-full", "after a reload");
      Object.assign(win, { isFullScreen: () => false });
      win.emit("leave-full-screen");
      await until(async () => (await marks()) === "", "out of it");
    },
  );

  await check("the line tells the hub what this app can do", async () => {
    const dialled = () => asked.find(({ path }) => path === "/eve/v1/hub/mac/link");
    await until(dialled, "the line");
    assert.deepEqual(dialled()?.can, ["browse", "steps", "notice", "sent", "hub"]);
  });

  await check("the page places the window's buttons, but in full screen", async () => {
    const win = big();
    const placed: unknown[] = [];
    let full = false;
    const usual = win.isFullScreen;
    Object.assign(win, {
      setWindowButtonPosition: (at: unknown) => placed.push(at),
      isFullScreen: () => full,
    });
    assert.equal(await said(win, "placeButtons({ x: 44, y: 26 })"), null);
    assert.deepEqual(placed.splice(0), [{ x: 44, y: 26 }]);
    for (const at of ["undefined", "{ x: -4, y: 17 }", "{ x: 18, y: 900 }", '{ x: "18", y: 17 }'])
      assert.match(await said(win, `placeButtons(${at})`), /^refused: .*not a place/, at);
    full = true;
    await said(win, "placeButtons({ x: 18, y: 17 })");
    assert.deepEqual(placed, []);
    full = false;
    win.emit("leave-full-screen");
    assert.deepEqual(placed, [{ x: 18, y: 17 }]);
    Object.assign(win, { isFullScreen: usual });
  });

  await check("the look is dark until the page says otherwise, and kept", async () => {
    const win = big();
    const isLight = () => run(win, "matchMedia('(prefers-color-scheme: light)').matches");
    assert.deepEqual([nativeTheme.themeSource, await isLight()], ["dark", false]);
    await shoot(win, "window-dark");
    assert.equal(await said(win, 'setLook("light")'), null);
    await until(isLight, "light");
    assert.equal(nativeTheme.themeSource, "light");
    await shoot(win, "window-light");
    const kept = () => JSON.parse(readFileSync(join(data, "settings.json"), "utf8")).look;
    assert.equal(kept(), "light");
    for (const look of ['"system"', '"__proto__"', "undefined", "{}"])
      assert.match(await said(win, `setLook(${look})`), /^refused: .*no such look/, look);
    assert.equal(nativeTheme.themeSource, "light");
    await said(win, 'setLook("mac")');
    assert.deepEqual([nativeTheme.themeSource, kept()], ["system", "mac"]);
    await said(win, 'setLook("dark")');
  });

  await check("the page has the Mac's own menu, and only lines of words in it", async () => {
    const win = big();
    const items =
      '[{ id: "a", label: "Rename" }, { separator: true }, { id: "b", label: "Remove", off: true }]';
    let picked = said(win, `menu(${items})`);
    await until(() => shown, "the menu");
    assert.deepEqual([labels(), shown?.at], [["Rename", "Remove"], { x: undefined, y: undefined }]);
    assert.equal(shown?.menu.items.at(-1)?.enabled, false);
    shown?.close(shown.menu.items[0]);
    assert.equal(await picked, "a");
    picked = said(win, `menu(${items}, { x: 40, y: 90.6 })`);
    await until(() => shown, "the menu at a place");
    assert.deepEqual(shown?.at, { x: 40, y: 91 });
    shown?.close();
    assert.equal(await picked, null);
    for (const no of ["[]", "null", '[{ role: "quit" }]', '[{ id: "a", label: "x\\ny" }]', '"x"'])
      assert.match(await said(win, `menu(${no})`), /^refused: .*not a menu/, no);
    assert.equal(shown, null);
  });

  await check(
    "a right click has a menu on words and in a field, and none on plain page",
    async () => {
      const win = big();
      const at = async (id: string) => {
        const { x, y } = await run(
          win,
          `(({ x, y }) => ({ x: Math.round(x + 40), y: Math.round(y + 38) }))(document.getElementById("${id}").getBoundingClientRect())`,
        );
        return id === "field" || id === "out" ? { x: x - 30, y: y - 32 } : { x, y };
      };
      const right = async (id: string, hasMenu = true) => {
        shown = null;
        const place = { ...(await at(id)), button: "right" as const, clickCount: 1 };
        win.webContents.sendInputEvent({ type: "mouseDown", ...place });
        win.webContents.sendInputEvent({ type: "mouseUp", ...place });
        // One that comes may take its time on a busy computer. That none comes is only known by waiting.
        await (hasMenu ? until(() => shown, `a menu on ${id}`) : wait(300));
        return labels();
      };
      assert.equal(await right("plain", false), undefined);
      // A right click on a Mac selects the word under it, and that has a menu. Elsewhere nothing is selected.
      const onMac = process.platform === "darwin";
      assert.equal((await right("words", onMac))?.includes("&Copy"), onMac || undefined);
      await run(win, "getSelection().selectAllChildren(words)");
      assert.ok((await right("words"))?.includes("&Copy"));
      await run(win, "getSelection().empty(); field.select()");
      for (const label of ["Cu&t", "&Copy", "&Paste"])
        assert.ok((await right("field"))?.includes(label), label);
      await run(win, "field.blur(); getSelection().empty()");
      assert.ok((await right("out"))?.includes("Copy Lin&k"));
      shown = null;
    },
  );

  await check(
    "what their own tools may do is picked in the Mac's menu, and nowhere else",
    async () => {
      const win = big();
      const theirs = join(process.env.CLAUDE_CONFIG_DIR ?? "", ".claude.json");
      writeFileSync(theirs, JSON.stringify({ mcpServers: { files: { command: "npx" } } }));
      const boxes: string[] = [];
      let isMeant = false;
      dialog.showMessageBox = (async (_win: BrowserWindow, { message }: { message: string }) => {
        boxes.push(message);
        return { response: isMeant ? 1 : 0 };
      }) as unknown as typeof dialog.showMessageBox;
      const kept = () => JSON.parse(readFileSync(join(data, "settings.json"), "utf8")).ownTools;
      /** Has the page ask for the menu, and the person pick this line of it, or none. */
      const picks = async (label?: string) => {
        // Neither what is picked nor where it opens is the page's to say.
        const after = said(win, 'chooseOwnTools("all", { x: 1, y: 1 })');
        await until(() => shown, "the menu");
        const lines = ["Ask every time", "Allow read-only", "Allow all"];
        assert.deepEqual([labels(), shown?.at], [lines, { x: undefined, y: undefined }]);
        shown?.close(shown.menu.items.find((line) => line.label === label));
        return (await after).allows;
      };
      const { allows, found } = await said(win, "ownTools()");
      assert.equal(allows, "Ask every time");
      assert.deepEqual(
        found.find(({ name }: { name: string }) => name === "files"),
        { name: "files", from: "Claude Code" },
      );
      assert.equal(await picks(), "Ask every time");
      assert.equal(await picks("Allow read-only"), "Allow read-only");
      assert.deepEqual([kept(), boxes.length], ["read", 0]);
      assert.equal(await picks("Allow all"), "Allow read-only", "until they say that they mean it");
      assert.deepEqual([kept(), boxes.length], ["read", 1]);
      isMeant = true;
      assert.equal(await picks("Allow all"), "Allow all");
      assert.deepEqual([kept(), boxes.length], ["all", 2]);
      assert.equal(await picks("Ask every time"), "Ask every time");
      assert.deepEqual([kept(), boxes.length], ["ask", 2], "less is never asked about");
    },
  );

  await check(
    "a skill's text goes to the page only once the person said so on the Mac",
    async () => {
      const win = big();
      const at = join(process.env.CLAUDE_CONFIG_DIR ?? "", "skills", "release-notes");
      mkdirSync(at, { recursive: true });
      const text = "---\nname: release-notes\ndescription: Writes them\n---\nSteps.";
      writeFileSync(join(at, "SKILL.md"), text);
      writeFileSync(join(at, "logo.png"), Buffer.from([0x89, 0xff, 0x00]));
      const boxes: { message: string; detail: string; defaultId: number }[] = [];
      let isMeant = false;
      dialog.showMessageBox = (async (_win: BrowserWindow, box: (typeof boxes)[number]) => {
        boxes.push(box);
        return { response: isMeant ? 1 : 0 };
      }) as unknown as typeof dialog.showMessageBox;
      const skill = { name: "release-notes", description: "Writes them", from: "Claude Code" };
      const mine = (all: { name: string }[]) => all.find(({ name }) => name === skill.name);
      assert.deepEqual(mine(await said(win, "skills([])")), skill, "no text, and nothing of it");
      const { hash } = mine(await said(win, 'skills(["release-notes"])')) as { hash?: string };
      assert.match(hash ?? "", /^[0-9a-f]{64}$/);
      assert.equal(await said(win, 'copySkill("release-notes")'), null);
      assert.match(boxes[0]?.message ?? "", /“release-notes” to the hub/);
      assert.match(boxes[0]?.detail ?? "", /1 file\..*\n\n1 file of it will stay here/s);
      assert.equal(boxes[0]?.defaultId, 0, "what they type elsewhere is no yes");
      isMeant = true;
      assert.deepEqual(await said(win, 'copySkill("release-notes")'), [{ path: "SKILL.md", text }]);
      for (const no of ['"../x"', "7", "undefined"])
        assert.match(await said(win, `copySkill(${no})`), /^refused: .*no such skill/, no);
      assert.equal(boxes.length, 2);
    },
  );

  await check("the menu bar opens pages and tells the page what was pressed", async () => {
    const win = big();
    await heard();
    for (const [label, ...what] of [
      ["Home", "navigate", "/today"],
      ["Inbox", "navigate", "/inbox"],
      ["Settings…", "navigate", "/settings"],
      ["Search…", "search", null],
      ["Show or Hide Sidebar", "toggle-sidebar", null],
      ["Open Location…", "address", null],
      ["Tab 3", "tab", 3],
      ["Show Next Tab", "tab", "next"],
    ]) {
      press(label as string);
      assert.deepEqual(await hears(label as string), [what], label as string);
    }
    assert.equal(win.webContents.getURL(), `${origin}/`, "nothing was loaded anew");
  });

  await check("Main Chat is the web app's own, from every place that has it", async () => {
    await heard();
    const ways: [string, () => unknown][] = [
      ["⌘N", () => press("Main Chat")],
      ["the Dock", () => dock?.items[0]?.click()],
      [
        "the icon's menu",
        () => {
          tray?.emit("right-click", {}, {});
          shown?.menu.items.find(({ label }) => label === "Main chat")?.click();
        },
      ],
    ];
    await run(big(), 'void (document.documentElement.dataset.newChat = "yes")');
    for (const [name, way] of ways) {
      way();
      assert.deepEqual(await hears(name), [["new-chat", null]], name);
    }
    press("New Tab");
    assert.deepEqual(await hears("⌘T"), [["tab", "new"]]);
    // One from before it has the start page, which was a new chat then.
    await run(big(), "delete document.documentElement.dataset.newChat");
    for (const [name, way] of ways) {
      way();
      assert.deepEqual(await hears(name), [["navigate", "/"]], name);
    }
    shown = null;
  });

  await check("what the page places is where it draws it, at every zoom", async () => {
    const win = big();
    const placed: unknown[] = [];
    Object.assign(win, { setWindowButtonPosition: (at: unknown) => placed.push(at) });
    const zoom = () => run(win, "document.documentElement.style.getPropertyValue('--zoom')");
    assert.equal(await zoom(), "");
    for (const [level, buttons, menu] of [
      [1, { x: 22, y: 22 }, { x: 960, y: 120 }],
      [-2, { x: 13, y: 10 }, { x: 556, y: 69 }],
    ] as const) {
      win.webContents.setZoomLevel(level);
      await until(async () => Math.abs(Number(await zoom()) - 1.2 ** level) < 0.001, "it is told");
      await said(win, "placeButtons({ x: 18, y: 17 })");
      assert.deepEqual(placed.splice(0), [buttons]);
      const picked = said(win, 'menu([{ id: "a", label: "Rename" }], { x: 800, y: 100 })');
      await until(() => shown, "the menu");
      assert.deepEqual(shown?.at, menu);
      shown?.close();
      await picked;
    }
    win.webContents.setZoomLevel(0);
    await until(async () => (await zoom()) === "", "as it was");
  });

  await check("signing out in full screen leaves Sign in's window, and no larger one", async () => {
    const win = big();
    const usual = win.isFullScreen;
    let full = true;
    Object.assign(win, { isFullScreen: () => full, setFullScreen: () => {} });
    await moves("/sign-in");
    await wait(200);
    // macOS is on its way out of it, and takes no size until then.
    assert.deepEqual([win.getSize(), win.isResizable()], [[1280, 820], true]);
    full = false;
    win.emit("leave-full-screen");
    await until(() => win.getSize()[0] === 920, "Sign in's own size");
    assert.equal(win.isResizable(), false);
    await moves("/");
    await until(() => win.getSize()[0] === 1280, "the app's again");
    // In again before it was out of it: nothing makes that one small.
    full = true;
    await moves("/sign-in");
    await moves("/");
    full = false;
    win.emit("leave-full-screen");
    await wait(200);
    assert.deepEqual([win.getSize(), win.isResizable()], [[1280, 820], true]);
    Object.assign(win, { isFullScreen: usual });
  });

  await check("Close Tab is the web app's first, and the window's when it has none", async () => {
    const win = big();
    BrowserWindow.getFocusedWindow = () => win;
    win.setBounds({ x: 60, y: 40, width: 700, height: 600 });
    await run(win, "takes = true");
    press("Close Tab");
    assert.deepEqual(await hears("⌘W"), [["close-tab", null]]);
    await wait(700);
    assert.equal(win.isDestroyed(), false);
    await run(win, "takes = false");
    press("Close Tab");
    await until(() => win.isDestroyed(), "the window closes");
    const { full, ...place } = JSON.parse(readFileSync(join(data, "window.json"), "utf8"));
    assert.deepEqual([place, full], [{ x: 60, y: 40, width: 700, height: 600 }, false]);
    // A click in the Dock opens it where it was.
    app.emit("activate", {}, false);
    await until(() => windows().some((one) => one.isVisible()), "the window again");
    assert.deepEqual(big().getBounds(), place);
  });

  await check("signed in, the small window opens at once, as high as its page is", async () => {
    await until(() => windows().some(isSmall), "its page is loaded");
    assert.equal(small().isVisible(), false);
    // Else it would go on asking the hub for news that nobody looks at.
    assert.equal(await run(small(), "document.visibilityState"), "hidden");
    await until(async () => {
      if (!small().isVisible()) tray?.emit("click", {}, {});
      return small().isVisible();
    }, "it opens");
    const { width, height } = small().getBounds();
    assert.deepEqual([width, height], [372, 484]);
    await until(async () => (await run(small(), "document.activeElement.id")) === "ask", "its box");
    await shoot(small(), "menu-bar-dark");
    await said(small(), 'setLook("light")');
    await shoot(small(), "menu-bar-light");
    await said(small(), 'setLook("dark")');
    await said(small(), "menuBar.fit(300)");
    assert.equal(small().getBounds().height, 300);
  });

  await check("it closes by Escape, a click elsewhere, the icon and the shortcut", async () => {
    const opens = async () => {
      await wait(300);
      tray?.emit("click", {}, {});
      await until(() => small().isVisible(), "open");
    };
    small().webContents.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
    await until(() => !small().isVisible(), "Escape");
    await opens();
    small().emit("blur");
    assert.equal(small().isVisible(), false);
    // The click on the icon is what took its focus.
    tray?.emit("click", {}, {});
    assert.equal(small().isVisible(), false);
    await opens();
    tray?.emit("click", {}, {});
    assert.equal(small().isVisible(), false);
    await wait(300);
    shortcut();
    assert.equal(small().isVisible(), true);
    BrowserWindow.getFocusedWindow = () => small();
    for (const label of ["Close Tab", "Close Window"]) {
      if (!small().isVisible()) await opens();
      press(label);
      assert.equal(small().isVisible(), false, label);
    }
    BrowserWindow.getFocusedWindow = () => big();
    await opens();
    // The menu of before, on a right click.
    tray?.emit("right-click", {}, {});
    assert.deepEqual([small().isVisible(), labels()?.length], [false, 6]);
    shown = null;
  });

  await check("it is seen only once it is drawn: first, and after another look", async () => {
    const win = small();
    const seen: string[] = [];
    // Only a Mac and Windows have it. What its page looks like by then is what the person sees of it.
    win.setOpacity = (to) => {
      seen.push(`${to} ${win.isVisible()}`);
    };
    const opens = async () => {
      // The click that hides it is not one that opens it.
      await wait(300);
      shortcut?.();
      await until(() => win.isVisible(), "open");
      await wait(400);
      shortcut?.();
      await until(() => !win.isVisible(), "hidden");
      return seen.splice(0);
    };
    await opens();
    assert.deepEqual(await opens(), [], "at once");
    nativeTheme.themeSource = "light";
    await wait(100);
    assert.deepEqual(await opens(), ["0 false", "1 true"]);
    nativeTheme.themeSource = "dark";
    await opens();
  });

  await check("each window may ask only what is for it", async () => {
    const no = /^refused: .*not the web app's page/;
    for (const call of [
      ...["chooseWorkspace()", 'signIn("claude")', 'setShortcut("Off")', "openAtLogin(true)"],
      ...['browser.open("https://example.com/")', "browser.place(null)"],
      ...["placeButtons({ x: 18, y: 17 })", "ownTools()", "chooseOwnTools()"],
      ...["skills([])", 'copySkill("release-notes")'],
    ])
      assert.match(await said(small(), call), no, call);
    for (const call of ["menuBar.fit(200)", 'menuBar.open("/")', "menuBar.quit()"])
      assert.match(await said(big(), call), no, call);
    for (const height of ["0", "-5", '"300"', "NaN", "undefined"])
      assert.match(
        await said(small(), `menuBar.fit(${height})`),
        /^refused: .*not a height/,
        height,
      );
    for (const path of ['"//evil.example"', '"https://evil.example/"', '"javascript:x"', "7"])
      assert.match(await said(small(), `menuBar.open(${path})`), /^refused: .*not a page/, path);
    // Both read what is no secret of theirs. No Claude is installed here.
    for (const win of [big(), small()]) {
      assert.match(await said(win, "version()"), /^\d/);
      assert.deepEqual(await said(win, 'models("claude")'), []);
      assert.equal(await said(win, 'usage("claude")'), null);
      assert.match(await said(win, 'models("rm")'), /^refused: .*no such app/);
      assert.match(await said(win, 'usage("toString")'), /^refused: .*no such app/);
    }
  });

  await check(
    "a message from the small window comes from this Mac, as one from the app's does",
    async () => {
      asked.length = 0;
      const post = (path: string) =>
        run(small(), `fetch("${path}", { method: "POST", body: "{}" }).then(() => 0)`);
      await post("/eve/v1/session");
      await post("/eve/v1/hub/profile");
      assert.match(asked[0]?.key ?? "", /^[0-9a-f]{64}$/);
      assert.equal(asked[1]?.key, undefined);
    },
  );

  await check("it opens pages in the app's window, by the bridge or by a link", async () => {
    await heard();
    for (const [n, open] of [
      'thisMac.menuBar.open("/chat/new-1?x=1")',
      'history.pushState({}, "", "/chat/new-1?x=1")',
      'open("/chat/new-1?x=1") && 0',
      'location.assign("/chat/new-1?x=1")',
    ].entries()) {
      await until(async () => {
        if (!windows().some(isSmall)) return false;
        if (!small().isVisible()) tray?.emit("click", {}, {});
        return small().isVisible();
      }, `it opens for ${n}`);
      await run(small(), `void (${open})`).catch(() => undefined);
      assert.deepEqual(await hears(open), [["navigate", "/chat/new-1?x=1"]], open);
      assert.ok(!windows().some((win) => isSmall(win) && win.isVisible()), "it closes");
    }
    await until(() => windows().some(isSmall), "its page again");
  });

  await check("or only that window, as it was left", async () => {
    await until(async () => {
      if (!small().isVisible()) tray?.emit("click", {}, {});
      return small().isVisible();
    }, "it is open");
    let raised = 0;
    const { show } = big();
    big().show = () => void raised++;
    await run(small(), "void thisMac.menuBar.open()");
    await until(() => raised === 1, "the app's window");
    big().show = show;
    await wait(200);
    assert.deepEqual([small().isVisible(), await heard()], [false, []]);
  });

  await check("the icon says what the small window does: what waits, and who works", async () => {
    const reads = () => run(small(), 'void fetch("/eve/v1/hub/frame")');
    for (const [inboxCount, working, says] of [
      [2, [{ agent: "a1" }], "Oryxa Hub — Needs your answer"],
      [0, [{ agent: "a1" }], "Oryxa Hub — Working"],
      [0, [], "Oryxa Hub — Ready"],
    ] as const) {
      frame = { inboxCount, working };
      // As it does when it opens, and after an answer.
      await reads();
      await until(() => states.at(-1) === says, says);
    }
  });

  await check("the icon says when an agent works, and whose answer is over", async () => {
    states.length = 0;
    const turn = { type: "turn", session: "ses_a", turn: "ses_a.turn_0", at: 1, app: "claude" };
    const more = { text: "Hi", history: [], about: "", permission: "ask", tools: [] };
    const who = { id: "a1", name: "Mila" };
    line?.write(`data: ${JSON.stringify({ ...turn, ...more, model: "big", who })}\n\n`);
    // There is no Claude here, so it is soon over.
    await until(() => states.length > 1, "it works, and is done");
    assert.deepEqual(states, ["Oryxa Hub — Working", "Oryxa Hub — Ready"]);
    assert.deepEqual(notices, [], "the web app tells while its window is open");
  });

  await check("with the app's window closed, a reminder says who and never what", async () => {
    await until(async () => (await run(small(), "typeof heard")) === "object", "its page");
    big().close();
    const down = { type: "reminder", ids: ["r1"] };
    line?.write(`data: ${JSON.stringify(down)}\n\n`);
    await until(() => notices.length > 0, "the notification");
    const [notice] = notices;
    assert.deepEqual([notice?.title, notice?.body], ["You have a reminder", "Open it to see."]);
    assert.deepEqual(
      await heard(small()),
      [["reminder", null]],
      "the page was asked for a picture",
    );
    notice?.emit("click", {});
    await until(() => windows().some((win) => !isSmall(win)), "a click opens the app");
  });

  await check("someone else's sign-in, and signing out, take its page away", async () => {
    const was = small();
    person = "alan";
    await session.defaultSession.cookies.remove(origin, "__Host-hub_session");
    await until(() => was.isDestroyed(), "signed out");
    await signIn();
    await until(() => windows().some(isSmall), "alan's page");
    const alans = small();
    person = "grace";
    line?.end();
    await until(() => alans.isDestroyed(), "grace came on the line");
  });

  await check("one that macOS closed, or whose page crashed, is there again after", async () => {
    for (const end of [
      () => small().close(),
      () => small().webContents.forcefullyCrashRenderer(),
      () =>
        small()
          .webContents.loadURL("http://localhost:1/menu-bar")
          .catch(() => undefined),
    ]) {
      await until(() => windows().some(isSmall), "the page");
      const was = small();
      await until(() => {
        if (was.getBounds().height !== 484) tray?.emit("click", {}, {});
        return was.getBounds().height === 484;
      }, "it is ready");
      void end();
      await until(() => was.isDestroyed(), "it is gone");
      shown = null;
      tray?.emit("click", {}, {});
      assert.equal(labels()?.length, 6, "the menu meanwhile");
    }
  });

  await check("with a web app from before it, everything is as it was", async () => {
    await until(() => windows().some(isSmall), "the page");
    isOld = true;
    small().webContents.reload();
    await wait(800);
    shown = null;
    tray?.emit("click", {}, {});
    assert.deepEqual(labels(), [
      ...["Oryxa Hub — Ready", "Open Oryxa Hub", "Main chat", "Open workspace", "Settings"],
      "Quit Oryxa Hub",
    ]);
    shown = null;
    await heard();
    shortcut();
    assert.deepEqual(
      await hears("a new chat"),
      [["navigate", "/"]],
      "a new chat in the app's window",
    );
    assert.equal(small().isVisible(), false);
  });

  await check("the app's own sheet wears the look, and says no by Escape", async () => {
    for (const look of ["light", "dark"] as const) {
      await said(big(), `setLook("${look}")`);
      const before = new Set(windows());
      const yes = showApprovalSheet(
        big(),
        {
          ...{ what: "Run this with access to your whole Mac?", lasts: "once", tool: "Bash" },
          ...{ detail: "npm install && open http://localhost:3000", defaultToNo: true },
          warning: "Protected file: ~/.zshrc",
        },
        new AbortController().signal,
      );
      const sheet = () => windows().find((win) => !before.has(win));
      await until(() => sheet()?.isVisible(), "the sheet");
      const its = sheet() as BrowserWindow;
      const ground = await run(its, "getComputedStyle(document.body).backgroundColor");
      assert.equal(ground, look === "light" ? "rgb(245, 245, 246)" : "rgb(27, 27, 30)");
      await wait(500);
      await shoot(its, `sheet-${look}`);
      its.webContents.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
      assert.equal(await yes, false);
    }
  });
}

async function start() {
  const server = createServer(answer);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const origin = `http://localhost:${(server.address() as { port: number }).port}`;
  const data = tempFolder("oryxa-app");
  // The person's own Claude is none of this test's: test-kit.ts has put nobody's first on the PATH.
  writeFileSync(join(data, "sh"), "#!/bin/sh\necho ORYXA_PATH=/nowhere\n", { mode: 0o755 });
  Object.assign(process.env, { HUB_WEB_ORIGIN: origin, SHELL: join(data, "sh") });
  app.setPath("userData", data);
  // As `electron .` has it; Electron's types leave it out.
  (app as unknown as { setAppPath: (path: string) => void }).setAppPath(
    join(import.meta.dirname, ".."),
  );
  standIn();
  await import("./main.ts");
  // Elsewhere than on a Mac it would end with its last window, and this with it.
  app.removeAllListeners("window-all-closed");
  app.on("window-all-closed", () => {});
  app.on("will-quit", () => process.exit(1));
  await app.whenReady();
  await checks(origin, data);
}

void start()
  .catch((error) => failures.push(String(error?.stack ?? error)))
  .then(() => {
    if (failures.length > 0) console.log(`${failures.length} failed: ${failures.join("; ")}`);
    app.exit(failures.length > 0 ? 1 : 0);
  });
