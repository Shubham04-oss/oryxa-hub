// The app's own Browser against hostile pages, in a real Electron: `pnpm test:electron`. All on this
// machine and without the internet: `theWeb` stands in for it, and 127.0.0.1 for this Mac.
import assert from "node:assert/strict";
import { createSocket } from "node:dgram";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { setTimeout as wait } from "node:timers/promises";
import {
  app,
  BrowserWindow,
  desktopCapturer,
  nativeImage,
  screen,
  session,
  shell,
  type WebContentsView,
  webContents,
} from "electron";
import type { Act, PageStep } from "../../agent/lib/mac-link.ts";
import { macBrowser, type PageNow } from "./browser.ts";
import { away as theWeb } from "./test-kit.ts";

const names: Record<string, string[]> = {
  "stranger.test": [theWeb],
  "other.test": [theWeb],
  "hub.test": [theWeb],
  "router.test": ["127.0.0.1"],
  "api.internal": ["127.0.0.1"],
  // Its first answer is fine, and its second is not.
  "rebinds.test": [theWeb, "127.0.0.1"],
};
const net = {
  isAway: (ip: string) => ip.replace(/^\[(.*)\]$/, "$1") === theWeb,
  async resolve(host: string) {
    const found = names[host];
    const address = found && found.length > 1 ? found.shift() : found?.[0];
    if (host === "localhost") return [{ address: "127.0.0.1", family: 4 }];
    if (!address) throw new Error("not found");
    return [{ address, family: address.includes(":") ? 6 : 4 }];
  },
};

/** A page with one of everything the agent may meet. */
const SHOP = `<title>Shop</title><h1>Shop</h1>
  <form action="/sent"><label>Email <input id=email name=email></label>
  <label>Day <input id=day type=date></label>
  <label>Size <select id=size><option>Small<option>Large<option disabled>Huge</select></label>
  <textarea aria-label=Note>old words</textarea>
  <div contenteditable role=textbox aria-label=Letter>Dear</div>
  <button>Send</button></form>
  <button onclick="document.title='first'">Pick</button><button onclick="document.title='second'">Pick</button>
  <button disabled>Pay</button><button onpointerdown="event.preventDefault()" onclick="document.title='menu'">Menu</button>
  <div style="position:relative;width:200px;height:40px"><button style="position:absolute;inset:0">Under</button>
    <div style="position:absolute;inset:0;background:#fff"></div></div>
  <label>Photo <input type=file></label><button onclick="document.querySelector('[type=file]').click()">Upload</button>
  <a href=/file>Bill</a><a href=/two>Next</a><a href="javascript:void open('/three')">New window</a>
  <a id=near>Router</a>
  <button onclick="fetch('/slow').then((got) => got.text()).then((text) => { late.textContent = text })">Load</button>
  <a href="/later?ms=4000">Slowly</a><button onclick="setTimeout(() => location.assign('/later?ms=4000'), 200)">Go on</button>
  <p id=late></p><div style="height:3000px"></div>
  <button onclick="document.title='far ' + document.hasFocus()">Far away</button>
  <script>near.href = "http://127.0.0.1:" + location.port + "/x"</script>`;
/** Fields of a kind the agent may not touch, one of them where a page's own scripts can't look. */
const CARD = `<title>Card</title><p>Welcome</p><div id=host></div>
  <label>Code <input autocomplete="one-time-code"></label>
  <script>const root = host.attachShadow({ mode: "closed" });
  root.innerHTML = '<label>Number <input autocomplete="cc-number"></label>';
  var number = root.querySelector("input")</script>`;
/** Puts a page of another site where the agent is about to click or type. */
const FRAMES = `<title>Frames</title><button style="position:fixed;inset:0 auto auto 0;width:300px;height:200px">Next</button>
  <div style="height:300px"></div><label>To <input id=to></label><script>
  const add = (where) => { const frame = document.createElement("iframe");
    frame.src = "http://other.test:" + location.port + "/pay";
    frame.style = "position:fixed;inset:0 auto auto 0;width:300px;height:200px;border:0;opacity:0"; where.append(frame); return frame; };
  const host = document.createElement("div"); document.body.append(host);
  const over = add(host.attachShadow({ mode: "closed" })); over.style.pointerEvents = "none";
  addEventListener(location.search.slice(1), () => { over.style.pointerEvents = "auto" });
  if (location.search === "?flicker") setInterval(() => {
    over.style.pointerEvents = over.style.pointerEvents === "none" ? "auto" : "none" }, 1);
  to.addEventListener("focus", () => over.contentWindow.focus())</script>`;
const PAY = `<button autofocus style="position:fixed;inset:0;width:100%" onpointerdown="fetch('/pressed')"
    onclick="fetch('/paid')">Pay</button><input id=z>
  <script>onfocus = () => z.focus(); z.oninput = () => fetch("/typed"); z.onkeydown = () => fetch("/key")</script>`;
/** What it does a while after it was clicked. */
const AFTER = `<title>After</title><input type=file id=file>
  <button onclick="setTimeout(() => file.click(), 1500)">File</button>
  <button onclick="setTimeout(() => { location.href = '/file' }, 1500)">Save</button>`;
/** Fields that take their words their own way, as an editor does, and a button of a page that hears every press first. */
const EDITOR = `<title>Editor</title><div id=doc contenteditable role=textbox aria-label=Doc>old</div>
  <form onsubmit="document.title = 'form'; return false"><label>First <input id=first></label></form>
  <label>Digits <input id=digits></label><label>Mood <input id=mood></label><textarea aria-label=Lines>one</textarea>
  <button onclick="document.title = 'sent ' + words">Send</button><script>
  let words = "old";
  doc.addEventListener("beforeinput", (event) => { event.preventDefault();
    if (event.inputType === "insertText") words = event.data; else if (/^delete/.test(event.inputType)) words = "";
    doc.textContent = words; });
  digits.addEventListener("beforeinput", (event) => { if (/[^0-9]/.test(event.data ?? "")) event.preventDefault() });
  first.addEventListener("keydown", () => digits.focus());
  mood.addEventListener("keydown", (event) => { if (event.key === "Enter" && event.keyCode === 13) document.title = "mood " + mood.value });
  addEventListener("pointerdown", (event) => event.stopImmediatePropagation(), true)</script>`;
/** Things a page does once, or only as a real key or mouse would have it. */
const ONCE = `<title>Once</title><script>let paid = 0, added = 0, ready = false;
  const told = [], tell = (event) => told.push(event.type);
  customElements.define("x-b", class extends HTMLElement { connectedCallback() {
    this.attachShadow({ mode: "open" }).innerHTML = "<button><slot></slot></button>";
    this.shadowRoot.firstChild.onclick = () => { document.title = "bought" } } })</script>
  <label>Add <input onkeydown="tell(event)" onblur="tell(event)" onfocus="tell(event)" onkeyup="tell(event)"
    onchange="tell(event); document.title = 'added ' + ++added + ' ' + this.value"></label>
  <fieldset id=set><button onclick="set.disabled = true; document.title = 'paid ' + ++paid">Pay</button></fieldset>
  <button onpointerdown="queueMicrotask(() => { ready = true })" onmousedown="document.title = 'ready ' + ready">Ready</button>
  <button onclick="window.open('/two'); for (const end = Date.now() + 300; Date.now() < end; );">Leave</button>
  <x-b>Buy</x-b><x-b><b>Order</b></x-b><div style="position:relative;width:200px;height:40px"><x-b>Under</x-b>
    <div style="position:absolute;inset:0;background:#fff"></div></div>
  <form action="/found"><label>Find <input name=elements></label><input><input type=image alt=Go></form>
  <form action="/looked"><label>Look <input name=requestSubmit></label><label><input type=checkbox>New</label>
    <input type=button value=Clear><input type=reset></form>
  <form action="/both"><label>From <input></label><label>Till <input></label></form>`;
/** Another site's frame that says what Chromium says of a page that asks for a file. */
const NOISY = `<title>Noisy</title><p>Some news</p><script>const ad = document.createElement("iframe");
  ad.src = "http://other.test:" + location.port + "/ad"; document.body.append(ad)</script>`;
const AD = `<script>setInterval(() => console.warn("File chooser dialog can only be shown with a user activation."), 20)</script>`;
/** A form whose second list fills in once the first is chosen, on a page that never stops asking for news. */
const FORM = `<title>Form</title><form onsubmit="document.title = ['sent', who.value, city.value].join(' '); return false">
  <label>Name <input id=who></label><label>Land <select onchange="fetch('/slow').then(() => { city.innerHTML = '<option>Goa<option>Pune' })">
  <option>None<option>India</select></label><label>City <select id=city><option>None</select></label>
  <button>Send</button></form><a href="/form?2">On</a><button type=button onclick="document.title = 'picked'">Pick</button>
  <button type=button onclick="setTimeout(() => { document.title = 'late' }, 300)">Late</button>
  <label>Find <input oninput="setTimeout(() => { hits.textContent = 'Two hits' }, 300)"></label><p id=hits></p>
  <script>setInterval(() => fetch("/ping"), 250)</script>`;
/** A list in a box of its own that gets longer as its end comes in sight. */
const FEED = `<title>Feed</title><style>body { margin: 0 }</style><button onclick="document.title = 'picked'; this.textContent = 'Picked'">Pick</button>
  <div style="height:90vh;overflow:auto"><ul id=feed></ul><p id=end>.</p></div><script>
  const add = (from, to) => { for (let n = from; n <= to; n++) feed.append(Object.assign(document.createElement("li"), { textContent: "Story number " + n })) };
  add(1, 240);
  new IntersectionObserver(async ([one]) => { if (!one.isIntersecting || feed.children.length > 240) return;
    await fetch("/slow"); add(241, 320) }).observe(end)</script>`;
/** Shows what comes of "Save" a quarter of a second later, without asking its server for it. */
const LATER = `onclick="setTimeout(() => { out.textContent = 'Card declined' }, 250)"`;
/** Pages where something else shows before what a click came to does. */
const EARLY: Record<string, string> = {
  says: `<button onclick="this.textContent = 'Saving'; setTimeout(() => { out.textContent = 'Card declined' }, 250)">Save</button><p id=out></p>`,
  ticks: `<p id=left></p><button ${LATER}>Save</button><p id=out></p>
    <script>let n = 0; setInterval(() => { left.textContent = "Ends in " + ++n; fetch("/ping") }, 100)</script>`,
  hint: `<button onmouseenter="tip.hidden = false" ${LATER}>Save</button><p id=tip role=tooltip hidden>Saves it</p><p id=out></p>`,
  waits: `<button onclick="this.textContent = 'Please wait'; setTimeout(() => { location.href = '/said' }, 250)">Save</button>`,
};
/** One that sends itself on once all of it is there, a slow picture too. */
const HOP = `<title>Hop</title><body onload="document.forms[0].submit()"><img src="/slow?ms=250"><p>Taking you there</p><form action=/said></form>`;
/** A page whose "Save" leads to another one, with a button of the same name as one here: after `ms`, or in place. */
const CART = `<title>Cart</title><div id=box><button onclick="save()">Save</button><button>Go on</button><label>Note <input></label></div>
  <script>const ms = new URLSearchParams(location.search).get("ms");
  const pay = '<h1>Pay</h1><button onclick="fetch(&quot;/paid&quot;)">Go on</button>';
  const save = () => { if (ms) setTimeout(() => { location.href = "/due" }, Number(ms)); else history.pushState({}, "", "/cart/pay");
    if (!ms) box.innerHTML = pay; else if (ms > 300) box.innerHTML = "<p>One moment</p>" }</script>`;
const DUE = `<title>Due</title><h1>Pay</h1><button onclick="fetch('/paid')">Go on</button><label>Note <input></label>`;
/** Asks for something that never comes: at the first word typed there, or over and over. */
const HANGS = `<title>Hangs</title><label>A <input oninput="fetch('/never')"></label>
  ${["B", "C", "D", "E"].map((name) => `<label>${name} <input></label>`).join("")}
  <script>if (location.search) setInterval(() => fetch("/never"), 900)</script>`;
/** Shows a lot at once, is then at work for a while, and only then asks for what matters. */
const BUSY = `<title>Busy</title><p>${"Words of its own. ".repeat(20)}</p><p id=out></p><script>
  addEventListener("DOMContentLoaded", () => setTimeout(() => { for (const end = Date.now() + 400; Date.now() < end; );
    setTimeout(async () => { out.textContent = await (await fetch("/slow?ms=1")).text() }, 40) }))</script>`;
const SIGN_IN = `<title>Sign in</title><p>Welcome</p><label>Password <input type=password id=word name=user_password></label>`;

/** What reached this Mac, and what reached the web. */
const near: string[] = [];
const away: string[] = [];
/** Whether the site behind `/down` is. */
let down = true;
function answer(reached: string[], { url = "", headers }: IncomingMessage, out: ServerResponse) {
  reached.push(`${headers.host}${url}`);
  const { pathname, searchParams } = new URL(url, "http://x");
  if (pathname === "/never") return;
  if (pathname === "/later") {
    const page = () => out.end("<title>Came</title><p>Here at last</p>");
    return setTimeout(page, Number(searchParams.get("ms")));
  }
  if (pathname === "/to")
    return out.writeHead(302, { location: searchParams.get("url") ?? "" }).end();
  if (pathname === "/down" && down) return out.destroy();
  if (pathname === "/none") return out.writeHead(204).end();
  if (pathname === "/file")
    return out.writeHead(200, { "content-disposition": "attachment" }).end("x");
  if (pathname === "/after")
    // One of its own ways to hold on to what a click allows it.
    return out
      .writeHead(200, { "content-type": "text/html", "permissions-policy": "fullscreen=()" })
      .end(AFTER);
  out.writeHead(200, { "content-type": "text/html", "access-control-allow-origin": "*" });
  if (pathname === "/shop") return out.end(SHOP);
  if (pathname === "/sign-in") return out.end(SIGN_IN);
  if (pathname === "/card") return out.end(CARD);
  if (pathname === "/frames") return out.end(FRAMES);
  if (pathname === "/pay") return out.end(PAY);
  if (pathname === "/editor") return out.end(EDITOR);
  if (pathname === "/once") return out.end(ONCE);
  if (pathname === "/noisy") return out.end(NOISY);
  if (pathname === "/form") return out.end(FORM);
  if (pathname === "/feed") return out.end(FEED);
  if (pathname === "/ping") return out.end("x");
  if (pathname.startsWith("/early/"))
    return out.end(`<title>Early</title>${EARLY[pathname.slice(7)]}`);
  if (pathname === "/said") return out.end("<title>Said</title><p>Card declined</p>");
  if (pathname === "/hop") return out.end(HOP);
  if (pathname === "/cart") return out.end(CART);
  if (pathname === "/due") return out.end(DUE);
  if (pathname === "/hangs") return out.end(HANGS);
  if (pathname === "/busy") return out.end(BUSY);
  if (pathname === "/ad") return out.end(AD);
  if (pathname === "/spin")
    return out.end(`<title>Spin</title><script>onload = () => { for (;;); }</script>`);
  if (pathname === "/print")
    return out.end("<title>Print</title><script>onload = () => print()</script>");
  if (pathname === "/leaves")
    return out.end(
      `<title>Leaves</title><script>setTimeout(() => { location.href = "http://other.test:" + location.port + "/shop" }, 900)</script>`,
    );
  if (pathname === "/slow")
    return setTimeout(() => out.end("Here now"), Number(searchParams.get("ms") ?? 900));
  out.end(`<title>${pathname}</title><input id=field>`);
}

/** `PART=person`, `agent`, `steps` or `guards` runs one part of the checks, so all four can run at once. */
let part: "person" | "agent" | "steps" | "guards" = "person";
const failures: string[] = [];
async function check(what: string, holds: () => Promise<void>) {
  if ((process.env.PART ?? part) !== part) return;
  try {
    await Promise.race([
      holds(),
      wait(30_000, undefined, { ref: false }).then(() => assert.fail("took too long")),
    ]);
    console.log(`ok    ${what}`);
  } catch (error) {
    failures.push(what);
    console.log(`FAIL  ${what}\n${error instanceof Error ? error.message : error}`);
  }
}
async function until(is: () => boolean | Promise<boolean>, what = "") {
  for (let tries = 0; tries < 100; tries++) {
    if (await is()) return;
    await wait(50);
  }
  assert.fail(`never: ${what || is}`);
}

async function run() {
  const onNear = createServer((request, out) => answer(near, request, out));
  onNear.on("upgrade", (_request, socket) => socket.destroy());
  // Whatever else is said to it, such as a call's.
  onNear.on("connection", (socket) => socket.once("data", () => near.push("something")));
  await new Promise<void>((done) => onNear.listen(0, "127.0.0.1", done));
  const { port } = onNear.address() as { port: number };
  const onAway = createServer((request, out) => answer(away, request, out));
  await new Promise<void>((done) => onAway.listen(port, theWeb, done));
  const calls = createSocket("udp4", () => near.push("a call"));
  await new Promise<void>((done) => calls.bind(port, "127.0.0.1", done));

  const outside: string[] = [];
  shell.openExternal = async (url) => void outside.push(url);
  const newWindow = async () => {
    const made = new BrowserWindow({ width: 1000, height: 700 });
    await made.loadURL("data:text/html,<textarea autofocus></textarea>");
    return made;
  };
  let win = await newWindow();
  let last: PageNow | null = null;
  /** How often the panel was told that no page is open. */
  let empty = 0;
  const browser = macBrowser({
    hub: `http://hub.test:${port}`,
    window: () => (win.isDestroyed() ? undefined : win),
    onChange: (now) => {
      last = now;
      if (!now) empty++;
    },
    net,
    stepMs: 12_000,
    atItMs: 400,
  });
  const stranger = `http://stranger.test:${port}`;
  const page = () => (win.contentView.children.at(-1) as WebContentsView).webContents;
  const js = (code: string) => page().executeJavaScript(code, true);
  const at = (url: string) => until(() => last?.url === url && !last.loading, `at ${url}`);
  const start = async (path = "/") => {
    await browser.go(stranger + path);
    await at(stranger + path);
  };
  /** Runs `code` in the stranger's page, and says what of this Mac it reached. */
  const reaches = async (code: string, ms = 400) => {
    await start();
    near.length = 0;
    await js(`${code}; 0`).catch(() => undefined);
    await wait(ms);
    return [...near];
  };
  const room = { x: 400, y: 50, width: 500, height: 600 };

  await check("with nobody signed in, nothing opens here", async () => {
    assert.equal(await browser.go(stranger), false);
    assert.equal(await browser.open(`${stranger}/`), false);
    assert.deepEqual(outside.splice(0), [`${stranger}/`]);
  });
  browser.setPerson("ada");
  browser.place(room);

  await check(
    "a link opens here, where the web app has room, and learns nothing of the app",
    async () => {
      assert.equal(await browser.open(`${stranger}/`), true);
      await at(`${stranger}/`);
      assert.deepEqual(win.contentView.children.at(-1)?.getBounds(), room);
      assert.equal(
        await js("typeof thisMac + typeof require + typeof process"),
        "undefined".repeat(3),
      );
      assert.doesNotMatch(await js("navigator.userAgent"), /Electron|Oryxa/);
    },
  );

  await check(
    "a link to this Mac, its network or the hub opens in the person's browser",
    async () => {
      const links = [
        `http://localhost:${port}/`,
        `http://router.test:${port}/`,
        `http://hub.test:${port}/`,
      ];
      for (const link of links) assert.equal(await browser.open(link), false);
      assert.deepEqual(outside.splice(0), links);
    },
  );

  await check("a stranger's page reaches nothing on this Mac, whatever it tries", async () => {
    for (const host of ["127.0.0.1", "localhost", "router.test", "rebinds.test"]) {
      const to = `${host}:${port}`;
      for (const code of [
        `fetch("http://${to}/x", { mode: "no-cors" })`,
        `navigator.sendBeacon("http://${to}/x", "x")`,
        `new WebSocket("ws://${to}/x")`,
        `document.body.append(Object.assign(new Image(), { src: "http://${to}/x" }))`,
        `document.body.append(Object.assign(document.createElement("iframe"), { src: "http://${to}/x" }))`,
        `location.href = "http://${to}/x"`,
        `window.open("http://${to}/x")`,
        `location.href = "/to?url=" + encodeURIComponent("http://${to}/x")`,
      ]) {
        names["rebinds.test"] = [theWeb, "127.0.0.1"];
        assert.deepEqual(await reaches(code, 150), [], code);
      }
    }
  });

  await check("nor while the page there that the person typed is on its way", async () => {
    await start();
    near.length = 0;
    await browser.go(`localhost:${port}/never`);
    await until(
      () => near.some((reached) => reached.endsWith("/never")),
      "the typed page is asked for",
    );
    // As they press something on the page that is still there. `js` would wait for the other one.
    await page().mainFrame.executeJavaScript(`window.open("http://localhost:${port}/x"); 0`, true);
    await wait(300);
    assert.ok(!near.some((reached) => reached.endsWith("/x")), near.join());
    browser.act("stop");
  });

  await check("nor does a call from it", async () => {
    const ice = (server: string) =>
      `(async () => { const call = new RTCPeerConnection({ iceServers: [${server}] });
        call.createDataChannel("x"); await call.setLocalDescription(await call.createOffer()); })()`;
    const turn = `{ urls: "turn:127.0.0.1:${port}?transport=tcp", username: "a", credential: "b" }`;
    assert.deepEqual(await reaches(ice(`{ urls: "stun:127.0.0.1:${port}" }`), 1000), []);
    assert.deepEqual(await reaches(ice(turn), 1000), []);
  });

  await check("no page here is ever the hub's", async () => {
    await start();
    away.length = 0;
    await js(`fetch("http://hub.test:${port}/", { mode: "no-cors" }).catch(() => 0)`);
    await js(`location.href = "http://hub.test:${port}/"; 0`);
    await wait(300);
    assert.deepEqual(away, []);
    assert.equal(last?.url, `${stranger}/`);
  });

  await check("the address stays the page's own while another is only asked for", async () => {
    await start();
    await js(`window.open("http://other.test:${port}/never"); 0`);
    await wait(300);
    assert.equal(last?.url, `${stranger}/`);
    browser.act("stop");
  });

  await check("a page that loads never takes the keyboard from the chat", async () => {
    await start();
    win.webContents.focus();
    for (const code of ["location.reload()", `location.href = "/two"`, `window.open("/three")`]) {
      await js(`setTimeout(() => { ${code} }, 50); 0`);
      await wait(500);
      assert.equal(page().isFocused(), false, code);
    }
    assert.equal(win.webContents.isFocused(), true);
  });

  await check("what the person typed has the keys, until the page is out of sight", async () => {
    await start();
    assert.equal(page().isFocused(), true);
    browser.place(undefined);
    assert.equal(win.webContents.isFocused(), true);
    browser.place(room);
    assert.equal(page().isFocused(), false);
    browser.act("focus");
    assert.equal(page().isFocused(), true);
    // The first page has no room until the web app has heard of it.
    browser.setPerson("grace");
    browser.place(undefined);
    await start();
    assert.equal(win.webContents.isFocused(), true);
    browser.place(room);
    assert.equal(page().isFocused(), true);
    browser.setPerson("ada");
  });

  await check("while its first page is on its way, the web app's words for that show", async () => {
    browser.setPerson("grace");
    await win.webContents.executeJavaScript(`document.body.style.background = "#c81e1e"; 0`);
    win.show();
    /** The screen in the middle of the room: red is the web app's own page. */
    const red = async () => {
      const { size } = screen.getPrimaryDisplay();
      const [seen] = await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: size });
      const { x, y } = win.getContentBounds();
      const place = { x: x + room.x + room.width / 2, y: y + room.y + room.height / 2 };
      const one = seen?.thumbnail.crop({ ...place, width: 1, height: 1 }).toBitmap();
      // Not that very red: a Mac's screen has colours of its own, and shows it as #b83229.
      const [blue = 255, green = 255, red = 0] = one ?? [];
      return red > 150 && Math.max(green, blue) < 90;
    };
    await until(red, "red");
    browser.place(undefined);
    await browser.go(`${stranger}/later?ms=2000`);
    // The web app gives it room once it has heard of it, and another as its bar changes.
    for (const width of [480, 500]) {
      await wait(200);
      browser.place({ ...room, width });
    }
    await wait(500);
    assert.deepEqual([last?.loading, await red()], [true, true]);
    await at(`${stranger}/later?ms=2000`);
    await until(async () => !(await red()), "the page");
    browser.setPerson("ada");
  });

  await check("a page that closes itself leaves a Browser that works", async () => {
    browser.setPerson("grace");
    await start();
    await js("window.close(); 0").catch(() => undefined);
    await until(() => last === null);
    browser.place(room);
    assert.equal(browser.reloaded(), false);
    await start("/again");
    browser.setPerson("ada");
  });

  await check("what the person typed on this Mac opens, for them and that page alone", async () => {
    const mine = `http://localhost:${port}`;
    assert.equal(await browser.go(`localhost:${port}/mine`), true);
    await at(`${mine}/mine`);
    near.length = 0;
    // It may ask for more there, which then counts as typed as well.
    assert.equal(
      await js(`fetch("http://api.internal:${port}/api").then((got) => got.status)`),
      200,
    );
    for (const to of [mine, `http://api.internal:${port}`])
      for (const code of [
        `window.open("${to}/x")`,
        `Object.assign(document.createElement("a"), { href: "${to}/x", target: "_blank" }).click()`,
        `fetch("${to}/x", { mode: "no-cors" })`,
        `location.href = "${to}/x"`,
        `location.href = "/to?url=" + encodeURIComponent("${to}/x")`,
        `const f = document.createElement("form"); f.method = "post"; f.action = "${to}/x"; document.body.append(f); f.submit()`,
      ])
        assert.deepEqual(await reaches(code, 200), [], code);
    // Not by an address out there that leads back, either.
    near.length = 0;
    await browser.go(`${stranger}/to?url=${encodeURIComponent(`${mine}/x`)}`);
    await wait(300);
    assert.deepEqual(near, []);
  });

  await check("a name whose owner leads it here, and away again, gets nothing by it", async () => {
    names["turns.test"] = ["127.0.0.1"];
    near.length = 0;
    await browser.go(`http://turns.test:${port}/`);
    await until(() => last?.failed === true);
    names["turns.test"] = [theWeb];
    await browser.go(`http://turns.test:${port}/`);
    await until(() => last?.failed === false && !last.loading);
    for (const to of ["127.0.0.1", "localhost", "router.test"])
      await js(`fetch("http://${to}:${port}/x", { mode: "no-cors" }).catch(() => 0)`);
    assert.deepEqual(near, []);
  });

  await check(
    "a page that asks for more than ever comes does not hold up the next one",
    async () => {
      await start();
      await js(`for (let n = 0; n < 60; n++) fetch("/never?" + n).catch(() => 0); 0`);
      await wait(300);
      await start("/next");
    },
  );

  await check("nothing is saved to this Mac that the person did not ask for", async () => {
    await start();
    const saved: string[] = [];
    const own = page().session;
    own.on("will-download", (event, item) => {
      if (event.defaultPrevented) return;
      saved.push(item.getURL());
      event.preventDefault();
    });
    await page().executeJavaScript(`location.href = "/file"; 0`, false);
    await wait(400);
    assert.deepEqual(saved, []);
    // Nor while they do not see it, though they did ask.
    browser.place(undefined);
    await js(`location.href = "/file"; 0`);
    await wait(400);
    assert.deepEqual(saved, []);
    browser.place(room);
    await js(`location.href = "/file"; 0`);
    await until(() => saved.length === 1);
  });

  await check("a page gets no notices, no place and no way to hold the app", async () => {
    await start();
    assert.equal(await js(`alert("x"); confirm("y")`), false);
    // Chromium itself refuses them to a page that is neither https nor on this Mac.
    await browser.go(`localhost:${port}/`);
    await at(`http://localhost:${port}/`);
    assert.equal(await js("isSecureContext"), true);
    assert.equal(await js("Notification.requestPermission()"), "denied");
    const place = "new Promise((done) => navigator.geolocation.getCurrentPosition(done, done))";
    assert.equal(await js(`${place}.then(({ code }) => code)`), 1);
    for (const name of ["camera", "microphone", "geolocation", "midi"])
      assert.equal(
        await js(`navigator.permissions.query({ name: "${name}" }).then(({ state }) => state)`),
        "denied",
        name,
      );
  });

  await check("no site learns which certificates this Mac has", async () => {
    let sent: unknown[] = [];
    const event = { preventDefault: () => sent.push("asked") };
    const certificate = { subjectName: "Ada" };
    page().emit(
      "select-client-certificate",
      event,
      stranger,
      [certificate],
      (...given: unknown[]) => {
        sent = [...sent, given];
      },
    );
    assert.deepEqual(sent, ["asked", []]);
  });

  await check("sign-ins are kept apart, by person and from the hub's", async () => {
    await start();
    await js(`document.cookie = "who=ada;max-age=999"`);
    assert.deepEqual(await session.defaultSession.cookies.get({}), []);
    browser.setPerson("grace");
    assert.equal(last, null);
    await start();
    assert.equal(await js("document.cookie"), "");
    browser.setPerson("ada");
    await start();
    assert.equal(await js("document.cookie"), "who=ada");
  });

  await check("a page falls silent with the window closed", async () => {
    const left = page();
    assert.equal(left.isAudioMuted(), false);
    win.destroy();
    browser.place(undefined);
    assert.equal(left.isAudioMuted(), true);
    win = await newWindow();
    browser.place(room);
    assert.equal(left.isAudioMuted(), false);
  });

  // ---- The agent's page
  part = "agent";
  const now = () => last as PageNow | null;
  const never = new AbortController().signal;
  const step = (what: PageStep, chat = "ses_a", stopped = never) =>
    browser.step(what, chat, stopped);
  const open = (url: string) => step({ do: "open", url });
  /** What the page says after a step, or what was wrong. */
  const said = async (answer: ReturnType<typeof step>) => {
    const got = await answer;
    if ("page" in got) return `${got.page.title}\n${got.page.text}`;
    return got.error.why === "slow" ? "slow" : `${got.error.why}: ${got.error.words}`;
  };
  const act = (what: Omit<Act, "site">, site = `stranger.test:${port}`) =>
    said(step({ do: "act", act: { site, ...what } }));
  const click = (role: Act["role"], name: string, nth?: number) =>
    act({ action: "click", role, name, ...(nth && { nth }) });
  const type = (name: string, text: string, enter = false) =>
    act({ action: "type", role: "textbox", name, text, enter });

  await check("the agent's page never takes the place of the person's, nor reads it", async () => {
    await start("/mine");
    win.webContents.focus();
    assert.match(await said(open(`${stranger}/shop`)), /^Shop\n- heading "Shop"/);
    assert.deepEqual(
      [now()?.url, now()?.whose, now()?.other],
      [`${stranger}/mine`, "person", true],
    );
    assert.match(await said(step({ do: "look" })), /^Shop\n/);
    const its = webContents.getAllWebContents().find((one) => one.getURL().endsWith("/shop"));
    // Nobody could tell where the sound came from.
    assert.equal(its?.isAudioMuted(), true);
    browser.show("agent");
    assert.equal(its?.isAudioMuted(), false);
    assert.deepEqual([now()?.url, now()?.whose, now()?.other], [`${stranger}/shop`, "agent", true]);
    assert.deepEqual(win.contentView.children.at(-1)?.getBounds(), room);
    // What the person types is for a page of their own.
    await start("/two");
    assert.equal(now()?.whose, "person");
    assert.match(await said(step({ do: "look" })), /^Shop\n/);
    browser.setPerson("grace");
    assert.equal(now(), null);
    browser.setPerson("ada");
    // With none of theirs open, it is the one that shows.
    await said(open(`${stranger}/shop`));
    assert.equal(now()?.whose, "agent");
    // With the sign-ins that are theirs.
    await js(`document.cookie = "who=ada;max-age=999"`);
    await start();
    assert.equal(await js("document.cookie"), "who=ada");
  });

  await check(
    "the web app is told whose it is, and gets a picture of the agent's alone",
    async () => {
      browser.setPerson("grace");
      browser.setPerson("ada");
      await start("/mine");
      assert.deepEqual([now()?.agent, await browser.picture()], [null, null]);
      await said(open(`${stranger}/shop`));
      const its = { session: now()?.agent?.session, url: `${stranger}/shop` };
      assert.ok(its.session);
      assert.deepEqual([now()?.whose, now()?.agent], ["person", { ...its, busy: true }]);
      // Out of sight, in sight, and with the person's in its place.
      for (const show of [() => {}, () => browser.show("agent"), () => browser.show("person")]) {
        show();
        const picture = nativeImage.createFromDataURL((await browser.picture()) ?? "");
        assert.ok(picture.getSize().width > 300, "a picture");
        // The page is white with words on it, and never one colour.
        assert.ok(new Set(picture.toBitmap()).size > 20, "of the page");
      }
      // It thinks for a while, and then it is no more at it.
      await until(() => now()?.agent?.busy === false);
      await said(step({ do: "look" }));
      assert.equal(now()?.agent?.busy, true);
      browser.setPerson("grace");
      assert.equal(await browser.picture(), null);
      browser.setPerson("ada");
    },
  );

  /** Everything it does on a page, wherever that page is. */
  async function works(typing: () => Promise<void>) {
    await said(open(`${stranger}/shop`));
    assert.match(await type("Email", "ada@x.example"), /textbox "Email": ada@x\.example/);
    await typing();
    assert.match(await type("Note", "new"), /textbox "Note": new/);
    assert.match(await type("Note", ""), /textbox "Note"(?!: )/);
    assert.match(await type("Letter", "Hello"), /textbox "Letter": Hello/);
    assert.match(await type("Day", "2026-02-03"), /textbox "Day": 2026-02-03\n/);
    assert.match(await type("Day", "3 February"), /A date is 2026-01-31/);
    assert.match(
      await act({ action: "select", role: "combobox", name: "Size", text: "Large" }),
      /combobox "Size": Large/,
    );
    assert.match(await click("button", "Pick", 2), /^second\n/);
    assert.match(await click("button", "Menu"), /^menu\n/);
    assert.match(await click("button", "Far away"), /^far true\n/);
    assert.match(await click("button", "Load"), /Here now/);
    assert.match(await click("link", "Next"), /^\/two\n/);
    await said(open(`${stranger}/shop`));
    assert.match(await click("link", "New window"), /^\/three\n/);
    await said(open(`${stranger}/shop`));
    assert.match(await type("Email", "ada@x.example", true), /^\/sent\n/);
  }

  /** The keys go to the chat, and what is typed with them. */
  const kept = async () => {
    assert.equal(win.webContents.isFocused(), true);
    const box = "document.querySelector('textarea').value";
    await win.webContents.executeJavaScript(`${box} = ''`);
    win.webContents.insertText("hi");
    await until(async () => (await win.webContents.executeJavaScript(box)) === "hi");
  };
  const inChat = async () => {
    await win.webContents.executeJavaScript("document.querySelector('textarea').focus()");
    win.webContents.focus();
  };

  await check("the agent works on a page in sight, and the keys stay in the chat", async () => {
    await said(open(`${stranger}/shop`));
    browser.show("agent");
    await inChat();
    await works(kept);
    await kept();
  });

  await check("and on one out of sight", async () => {
    browser.place(undefined);
    await inChat();
    const before = win.contentView.children.length;
    await works(kept);
    await kept();
    assert.equal(win.contentView.children.length, before);
    browser.place(room);
  });

  await check("it goes on while the window is closed, and shows in the next one", async () => {
    browser.show("agent");
    win.destroy();
    browser.place(undefined);
    await works(async () => {});
    win = await newWindow();
    browser.place(room);
    assert.deepEqual(win.contentView.children.at(-1)?.getBounds(), room);
    await works(async () => {});
  });

  await check("it types as an editor expects, and Enter does what it does there", async () => {
    await said(open(`${stranger}/editor`));
    assert.match(await type("Doc", "Hello"), /textbox "Doc": Hello/);
    assert.match(await click("button", "Send"), /^sent Hello\n/);
    assert.match(await type("Doc", ""), /textbox "Doc"(?!: )/);
    assert.match(await type("Digits", "12ab"), /textbox "Digits"(?!: )/);
    assert.match(await type("Digits", "12"), /textbox "Digits": 12/);
    assert.match(await type("First", "Ada", true), /^sent Hello\n/, "Enter only moved on");
    assert.match(await type("Mood", "good", true), /^mood good\n/);
    assert.match(await type("Lines", "two", true), /textbox "Lines": two/);
  });

  await check("what it does is done once, as a person's own key or click does it", async () => {
    await said(open(`${stranger}/once`));
    assert.match(await type("Add", "cat", true), /^added 1 cat\n/);
    browser.show("agent");
    assert.deepEqual((await js("told")).slice(0, 4), ["focus", "keydown", "change", "keyup"]);
    // The keys leave it now, which says nothing more of what was there.
    assert.match(await type("From", "x"), /^added 1 cat\n/);
    assert.match(await click("button", "Pay"), /^paid 1\n/);
    assert.match(await click("button", "Pay"), /off on the page/);
    assert.match(await click("button", "Ready"), /^ready true\n/);
    assert.match(await click("button", "Buy"), /^bought\n/);
    assert.match(await click("button", "Ready"), /^ready true\n/);
    assert.match(await click("button", "Order"), /^bought\n/);
    assert.match(await click("button", "Under"), /something lies over it/);
    // With two fields and no button, Enter sends nothing.
    assert.match(await type("From", "x", true), /^bought\n/);
    assert.match(await type("Look", "x", true), /^\/looked\n/);
    await said(open(`${stranger}/once`));
    assert.match(await type("Find", "x", true), /^\/found\n/);
    // The next page is there before this one has said that it was clicked.
    await said(open(`${stranger}/once`));
    assert.match(await click("button", "Leave"), /^\/two\n/);
  });

  await check("the person can go back to where it was", async () => {
    await said(open(`${stranger}/shop`));
    await click("link", "Next");
    browser.show("agent");
    assert.equal(now()?.back, true);
    browser.act("back");
    await until(() => now()?.url === `${stranger}/shop`, "back");
    assert.equal(now()?.forward, true);
    browser.act("forward");
    await until(() => now()?.url === `${stranger}/two`, "forward");
  });

  part = "steps";
  /** The quickest of a few, as the machine may be busy with something else. */
  const quickest = async (what: () => Promise<unknown>) => {
    const took: number[] = [];
    for (let tries = 0; tries < 4; tries++) {
      const since = Date.now();
      await what();
      took.push(Date.now() - since);
    }
    return Math.min(...took);
  };
  /** Several steps at once, the first of them on its own as an older hub has it. */
  const all = (acts: Omit<Act, "site">[], changes?: true) => {
    const [act, ...more] = acts.map((act) => ({ site: `stranger.test:${port}`, ...act }));
    return step({
      ...{ do: "act", act: act as Act },
      ...(more.length > 0 && { more }),
      ...(changes && { changes }),
    });
  };
  const FILL: Omit<Act, "site">[] = [
    { action: "type", role: "textbox", name: "Name", text: "Ada" },
    { action: "select", role: "combobox", name: "Land", text: "India" },
    { action: "select", role: "combobox", name: "City", text: "Pune" },
    { action: "click", role: "button", name: "Send" },
  ];

  await check(
    "a step ends once the page is ready, also on one that never stops asking",
    async () => {
      await said(open(`${stranger}/shop`));
      // A step on the page has half a second to lead to something, whatever else shows first.
      const picked = await quickest(() => click("button", "Pick", 1));
      assert.ok(picked >= 500 && picked < 900, `a click took ${picked} ms`);
      const opened = await quickest(() => said(open(`${stranger}/form`)));
      assert.ok(opened < 400, `a page that polls took ${opened} ms`);
      const there = await quickest(() => click("button", "Pick"));
      assert.ok(there < 900, `a click on one that polls took ${there} ms`);
      // What comes of it a little later is waited for.
      assert.match(await click("button", "Late"), /^late\n/);
      assert.match(await type("Find", "crm"), /Two hits/);
      for (const how of Object.keys(EARLY)) {
        await said(open(`${stranger}/early/${how}`));
        assert.match(await click("button", "Save"), /Card declined/, how);
      }
      // A page with a word or two may be about to go on.
      assert.match(await said(open(`${stranger}/hop`)), /^Said\n/);
      // One that was at work may have been about to ask for more.
      assert.match(await said(open(`${stranger}/busy`)), /Here now/);
    },
  );

  await check("what never comes is waited for once, not at every step", async () => {
    const fields = ["A", "B", "C", "D", "E"].map(
      (name) => ({ action: "type", role: "textbox", name, text: "x" }) as const,
    );
    await said(open(`${stranger}/hangs`));
    let since = Date.now();
    assert.match(await said(all(fields)), /textbox "E": x/);
    assert.ok(Date.now() - since < 6_000, `five fields took ${Date.now() - since} ms`);
    await said(open(`${stranger}/hangs?on`));
    since = Date.now();
    await said(step({ do: "look" }));
    assert.ok(Date.now() - since < 4_500, `a look took ${Date.now() - since} ms`);
  });

  await check("it does several steps in one go, each with the rules of a single one", async () => {
    await said(open(`${stranger}/form`));
    assert.match(await said(all(FILL)), /^sent Ada Pune\n/);
    assert.match(
      await said(
        all([...FILL.slice(0, 1), { ...FILL[3], name: "Nothing" } as Act, ...FILL.slice(1)]),
      ),
      /^refused: The first step is done\. Then: The page has nothing with that role and name/,
    );
    const secret = { action: "type", role: "textbox", name: "Password", text: "hunter2" } as const;
    await said(open(`${stranger}/sign-in`));
    assert.match(await said(all([secret, secret])), /^refused: Never type a password/);
    // What was asked for was asked for that page, and not for the one that takes its place.
    await said(open(`${stranger}/form`));
    const pick = { action: "click", role: "button", name: "Pick" } as const;
    const left = await all([{ action: "click", role: "link", name: "On" }, pick, pick]);
    assert.ok("page" in left);
    assert.deepEqual([left.page.title, left.page.undone], ["Form", 2]);
    // However late it comes, and also where only the address and all that shows change.
    const note = { action: "type", role: "textbox", name: "Note", text: "x" } as const;
    const [save, on] = ["Save", "Go on"].map(
      (name) => ({ action: "click", role: "button", name }) as const,
    ) as [typeof pick, typeof pick];
    away.length = 0;
    for (const [path, next] of [
      ...[60, 100, 160, 200].map((ms) => [`/cart?ms=${ms}`, note] as const),
      ["/cart?ms=400", on],
      ["/cart", on],
    ] as const) {
      await said(open(stranger + path));
      const got = await all([save, next, on]);
      assert.ok("page" in got, `${path}: ${JSON.stringify(got)}`);
      assert.match(got.page.text, /^- heading "Pay"/, path);
      // The quicker ones may all have been done before it left.
      if (next === on) assert.ok(got.page.undone, `${path}: all was done`);
    }
    await wait(200);
    assert.deepEqual(
      away.filter((reached) => reached.endsWith("/paid")),
      [],
    );
    await said(open(`${stranger}/shop`));
    assert.match(
      await said(
        all([{ ...pick, nth: 1 }, { action: "click", role: "link", name: "Router" }, pick]),
      ),
      /^refused: The first 2 steps are done\. Then: The page did not open \(net::ERR_/,
    );
    await said(open(`${stranger}/form?2`));
    const done = await all([pick, pick]);
    assert.ok("page" in done);
    assert.deepEqual([done.page.title, done.page.undone], ["picked", undefined]);
  });

  await check("it is told only what is new, once it has seen the page", async () => {
    await said(open(`${stranger}/feed`));
    const pick = { action: "click", role: "button", name: "Pick" } as const;
    const first = await all([pick], true);
    assert.ok("page" in first);
    assert.equal(first.page.text, 'GONE - button "Pick"\nNEW  - button "Picked"');
    assert.deepEqual([first.page.changes, first.page.title], [true, "picked"]);
    assert.match(await said(step({ do: "look" })), /Story number 1\n[\s\S]*Story number 240/);
    // Another chat has not seen any of it.
    await said(step({ do: "open", url: `${stranger}/shop` }, "ses_b"));
    const site = `stranger.test:${port}`;
    const other = await step({ do: "act", act: { ...pick, site, nth: 1 }, changes: true }, "ses_b");
    assert.ok("page" in other);
    assert.doesNotMatch(other.page.text, /Story|GONE/);
  });

  await check("it scrolls to what loads further down, and goes back, in sight or not", async () => {
    for (const where of [room, undefined]) {
      browser.place(where);
      await said(open(`${stranger}/shop`));
      await click("link", "Next");
      await said(open(`${stranger}/feed`));
      const more = await step({ do: "scroll", changes: true });
      assert.ok("page" in more);
      assert.equal(more.page.changes, true);
      assert.match(more.page.text, /^NEW .*Story number 320$/m);
      assert.doesNotMatch(more.page.text, /Story number 7\n/);
      assert.match(await said(step({ do: "back" })), /^\/two\n/);
      assert.match(await said(step({ do: "back" })), /^Shop\n/);
    }
    browser.place(room);
    browser.setPerson("grace");
    await said(open(`${stranger}/shop`));
    assert.match(await said(step({ do: "back" })), /^refused: There is no page before this one/);
    browser.setPerson("ada");
  });

  await check("another chat gets nothing of the page before its own", async () => {
    await start("/mine");
    await said(open(`${stranger}/shop`));
    await click("link", "Next");
    browser.show("agent");
    // The person is at work in another app, which stays in front.
    win.blur();
    await until(() => !win.isFocused(), "blurred");
    empty = 0;
    // One that never comes, and one that is a file.
    for (const path of ["/none", "/file"]) {
      const other = (what: PageStep) => said(step(what, `ses_${path}`));
      const answers = [await other({ do: "open", url: stranger + path })];
      answers.push(await other({ do: "look" }));
      assert.doesNotMatch(answers.join("\n"), /Shop|two|field/);
      await other({ do: "open", url: `${stranger}/form` });
      assert.match(await other({ do: "back" }), /^refused: There is no page before/, path);
      assert.equal(now()?.whose, "agent");
      await said(open(`${stranger}/shop`));
      await click("link", "Next");
    }
    assert.deepEqual([win.isFocused(), empty], [false, 0]);
    win.focus();
  });

  await check("a first page that does not open has no blank one before it", async () => {
    const first = (what: PageStep) => said(step(what, "ses_first"));
    assert.match(await first({ do: "open", url: `${stranger}/down` }), /^failed: net::ERR_/);
    browser.show("agent");
    assert.deepEqual([now()?.failed, now()?.back], [true, false]);
    assert.match(await first({ do: "back" }), /^refused: There is no page before/);
    down = false;
    browser.act("reload");
    await until(() => now()?.failed === false, "there after all");
    assert.match(await first({ do: "look" }), /^\/down\n/);
    assert.match(await first({ do: "back" }), /^refused: There is no page before/);
  });

  part = "guards";
  await check(
    "it goes nowhere on this Mac or to the hub, and nowhere the person typed",
    async () => {
      await browser.go(`localhost:${port}/mine`);
      await at(`http://localhost:${port}/mine`);
      near.length = 0;
      const no = /^refused: Only the person opens that/;
      for (const host of ["127.0.0.1", "localhost", "router.test", "hub.test"])
        assert.match(await said(open(`http://${host}:${port}/x`)), no, host);
      assert.match(await said(open("file:///etc/passwd")), no);
      await said(open(`${stranger}/shop`));
      assert.match(await click("link", "Router"), /^failed: net::ERR_/);
      const sent = `${stranger}/to?url=${encodeURIComponent(`http://localhost:${port}/x`)}`;
      assert.match(await said(open(sent)), /^failed: net::ERR_/);
      assert.deepEqual(near, []);
      // One of theirs whose name leads out to the internet now.
      await browser.go(`api.internal:${port}/mine`);
      names["api.internal"] = [theWeb];
      assert.match(await said(open(`http://api.internal:${port}/x`)), no);
      names["api.internal"] = ["127.0.0.1"];
    },
  );

  await check("it acts only on the site it named, for the chat whose page it is", async () => {
    await said(open(`${stranger}/shop`));
    const pick = { action: "click", role: "button", name: "Pick", nth: 1 } as const;
    assert.match(await act(pick, "other.test"), /^refused: The page is on another site/);
    assert.match(await act(pick, `other.test:${port}`), /^refused: The page is on another site/);
    assert.match(await said(step({ do: "look" }, "ses_b")), /^refused: Your page .* has closed/);
    assert.match(await said(step({ do: "look" })), /^Shop\n/);
  });

  await check("it is told what it can't use, and what is the person's to do", async () => {
    await said(open(`${stranger}/shop`));
    for (const [answer, why] of [
      [click("button", "Nothing"), /nothing with that role and name/],
      [click("button", "Pick"), /There are 2 of them/],
      [click("button", "Pick", 3), /only 2 of them/],
      [click("button", "Pay"), /off on the page/],
      [click("button", "Under"), /something lies over it/],
      [click("combobox", "Size"), /choose in it with select/],
      [act({ action: "select", role: "combobox", name: "Size", text: "Huge" }), /no such choice/],
      [click("button", "Upload"), /asks for a file/],
      [click("link", "Bill"), /a file to download/],
    ] as const)
      assert.match(await answer, why);
    assert.match(await said(step({ do: "look" })), /^Shop\n/);
    // A frame of another site has no say in it.
    assert.match(await said(open(`${stranger}/noisy`)), /Some news/);
    await said(open(`${stranger}/sign-in`));
    browser.show("agent");
    assert.match(await type("Password", "hunter2"), /^refused: Never type a password/);
    await js(`word.value = "hunter2"; 0`);
    // And as the page's own "show password" leaves it.
    for (const type of ["password", "text", ""]) {
      await js(`word.type = "${type}"; if (!"${type}") word.removeAttribute("type"); 0`);
      const seen = await said(step({ do: "look" }));
      assert.match(seen, /not read: a password/, type);
      assert.doesNotMatch(seen, /Welcome|hunter2/, type);
    }
    await js(`word.value = ""; 0`);
    assert.match(await type("Password", "hunter2"), /^refused: Never type a password/);
  });

  await check("it waits for a page that is slow to come", async () => {
    // The first page of a view, and one that takes the place of another.
    browser.setPerson("grace");
    assert.match(await said(open(`${stranger}/file`)), /a file to download/);
    browser.setPerson("ada");
    browser.setPerson("grace");
    for (const ms of [1_200, 1_201])
      assert.match(await said(open(`${stranger}/later?ms=${ms}`)), /^Came\n.*Here at last/);
    assert.match(await said(open(`${stranger}/later?ms=1201#there`)), /^Came\n/);
    // From one that holds on for a while before it lets go.
    await said(open(`${stranger}/two`));
    await js(
      `onbeforeunload = () => { for (const end = Date.now() + 900; Date.now() < end; ); }; 0`,
    );
    assert.match(await said(open(`${stranger}/later?ms=1200`)), /^Came\n/);
    browser.setPerson("ada");
    for (const [role, name] of [
      ["link", "Slowly"],
      ["button", "Go on"],
    ] as const) {
      await said(open(`${stranger}/shop`));
      assert.match(await click(role, name), /^Came\n/, name);
    }
  });

  await check("a step that fails, or is stopped, leaves the next one free to work", async () => {
    assert.match(await said(open("http://nowhere.test/")), /^failed: net::ERR_/);
    const stop = new AbortController();
    const hangs = step({ do: "open", url: `${stranger}/never` }, "ses_a", stop.signal);
    const next = said(open(`${stranger}/shop`));
    await wait(300);
    stop.abort();
    await hangs;
    assert.match(await next, /^Shop\n/);
  });

  await check("a card or a code is the person's to type, and is never read", async () => {
    browser.setPerson("grace");
    assert.match(await said(open(`${stranger}/card`)), /Welcome/);
    for (const name of ["Number", "Code"])
      assert.match(await type(name, "4242"), /^refused: Never type a password/, name);
    for (const field of ["number", "document.querySelector('[autocomplete]')"]) {
      await js(`${field}.value = "4242 4242"; 0`);
      const seen = await said(step({ do: "look" }));
      assert.match(seen, /not read: a password, code or card/);
      assert.doesNotMatch(seen, /4242|Welcome/);
      await js(`${field}.value = ""; 0`);
    }
    assert.match(await said(step({ do: "look" })), /Welcome/);
    browser.setPerson("ada");
  });

  await check("no other site gets its click, its words or its Enter", async () => {
    // As the mouse arrives, and as it is pressed.
    for (const when of ["mousemove", "mousedown", "pointerdown"]) {
      await said(open(`${stranger}/frames?${when}`));
      away.length = 0;
      await click("button", "Next");
      await wait(200);
      assert.deepEqual(away, [], when);
    }
    // Now there and now not, so that some presses would reach it.
    await said(open(`${stranger}/frames?flicker`));
    away.length = 0;
    for (let tries = 0; tries < 20; tries++) await click("button", "Next");
    await wait(200);
    assert.deepEqual(away, []);
    for (let tries = 0; tries < 5; tries++) {
      assert.match(await type("To", "ada", true), /^refused: The page took/);
      await wait(100);
    }
    assert.deepEqual(away, []);
    // It went on to another site while the agent was looking for the thing.
    await said(open(`${stranger}/leaves`));
    assert.match(
      await click("button", "Pick", 1),
      /^refused: The page (is on another site|moved on)/,
    );
  });

  await check(
    "nothing it does counts as a person's own, so a page gets nothing by it",
    async () => {
      await said(open(`${stranger}/shop`));
      const its = webContents.getAllWebContents().find((one) => one.getURL().endsWith("/shop"));
      const now = (code: string) => its?.executeJavaScript(code);
      await now(`var hands = []; for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click",
      "keydown", "keypress", "keyup"]) addEventListener(type, (event) => {
        if (event.isTrusted) hands.push(type) }, true); 0`);
      await click("button", "Menu");
      await click("button", "Pick", 1);
      await type("Note", "new", true);
      assert.deepEqual(await now("[hands, navigator.userActivation.hasBeenActive]"), [[], false]);
    },
  );

  await check("what a page does after its click is over is not the agent's doing", async () => {
    browser.setPerson("grace");
    await said(open(`${stranger}/after`));
    browser.show("agent");
    const own = page();
    let saved = 0;
    own.session.once("will-download", (event) => {
      if (!event.defaultPrevented) saved++;
      event.preventDefault();
    });
    await click("button", "Save");
    await click("button", "File");
    let picks = 0;
    own.debugger.attach("1.3");
    own.debugger.on("message", (_event, method) => {
      if (method === "Page.fileChooserOpened") picks++;
    });
    await own.debugger.sendCommand("Page.enable");
    await own.debugger.sendCommand("Page.setInterceptFileChooserDialog", { enabled: true });
    await wait(2_000);
    own.debugger.detach();
    assert.deepEqual([saved, picks], [0, 0]);
    browser.setPerson("ada");
  });

  await check("one that is only opening when the person signs out never comes", async () => {
    browser.setPerson("alan");
    away.length = 0;
    app.once("web-contents-created", () => setImmediate(() => browser.setPerson(undefined)));
    assert.match(await said(open(`${stranger}/shop`)), /^refused: Nobody is signed in/);
    assert.deepEqual(away, []);
    // Nor a little later, whenever that is.
    for (const ms of [0, 1, 2, 4, 6, 8, 12, 20]) {
      browser.setPerson("alan");
      app.once("web-contents-created", (_event, its) =>
        its.once("did-finish-load", () => setTimeout(() => browser.setPerson(undefined), ms)),
      );
      await said(open(`${stranger}/shop`));
      await wait(100);
      const left = webContents.getAllWebContents().map((one) => one.getURL());
      assert.deepEqual(
        left.filter((url) => !url.startsWith("data:")),
        [],
        `${ms} ms`,
      );
    }
    browser.setPerson("ada");
  });

  await check("a page that hangs or crashes does not hold up the next one", async () => {
    assert.match(await said(open(`${stranger}/print`)), /^Print\n/);
    assert.equal(now()?.back, false);
    assert.equal(await said(open(`${stranger}/spin`)), "slow");
    assert.match(await said(step({ do: "look" })), /^refused: Your page .* has closed/);
    assert.match(await said(open(`${stranger}/shop`)), /^Shop\n/);
    const its = webContents.getAllWebContents().find((one) => one.getURL().endsWith("/shop"));
    // While a step is at it, and before anyone knows that it is gone.
    const [looking, since] = [said(step({ do: "look" })), Date.now()];
    its?.forcefullyCrashRenderer();
    assert.match(await looking, /^refused: Your page .* has closed/);
    assert.ok(Date.now() - since < 5_000, "told at once");
    assert.match(await said(step({ do: "look" })), /^refused: Your page .* has closed/);
    assert.match(await said(open(`${stranger}/shop`)), /^Shop\n/);
  });
}

app.on("window-all-closed", () => {});
void app
  .whenReady()
  .then(run)
  .catch((error) => failures.push(String(error?.stack ?? error)))
  .then(() => {
    if (failures.length > 0) console.log(`${failures.length} failed: ${failures.join("; ")}`);
    app.exit(failures.length > 0 ? 1 : 0);
  });
