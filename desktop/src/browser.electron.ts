// The app's own Browser against hostile pages, in a real Electron: `pnpm test:electron`. All on this
// machine and without the internet: ::1 stands in for the web, and 127.0.0.1 for this Mac.
import assert from "node:assert/strict";
import { createSocket } from "node:dgram";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { setTimeout as wait } from "node:timers/promises";
import { app, BrowserWindow, session, shell, type WebContentsView } from "electron";
import { macBrowser, type PageNow } from "./browser.ts";

const names: Record<string, string[]> = {
  "stranger.test": ["::1"],
  "other.test": ["::1"],
  "hub.test": ["::1"],
  "router.test": ["127.0.0.1"],
  "api.internal": ["127.0.0.1"],
  // Its first answer is fine, and its second is not.
  "rebinds.test": ["::1", "127.0.0.1"],
};
const net = {
  isAway: (ip: string) => ip.replace(/^\[(.*)\]$/, "$1") === "::1",
  async resolve(host: string) {
    const found = names[host];
    const address = found && found.length > 1 ? found.shift() : found?.[0];
    if (host === "localhost") return [{ address: "127.0.0.1", family: 4 }];
    if (!address) throw new Error("not found");
    return [{ address, family: address.includes(":") ? 6 : 4 }];
  },
};

/** What reached this Mac, and what reached the web. */
const near: string[] = [];
const away: string[] = [];
function answer(reached: string[], { url = "", headers }: IncomingMessage, out: ServerResponse) {
  reached.push(`${headers.host}${url}`);
  const { pathname, searchParams } = new URL(url, "http://x");
  if (pathname === "/never") return;
  if (pathname === "/to")
    return out.writeHead(302, { location: searchParams.get("url") ?? "" }).end();
  if (pathname === "/file")
    return out.writeHead(200, { "content-disposition": "attachment" }).end("x");
  out.writeHead(200, { "content-type": "text/html", "access-control-allow-origin": "*" });
  out.end(`<title>${pathname}</title><input id=field>`);
}

const failures: string[] = [];
async function check(what: string, holds: () => Promise<void>) {
  try {
    await Promise.race([
      holds(),
      wait(15_000, undefined, { ref: false }).then(() => assert.fail("took too long")),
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
  await new Promise<void>((done) => onAway.listen(port, "::1", done));
  const calls = createSocket("udp4", () => near.push("a call"));
  await new Promise<void>((done) => calls.bind(port, "127.0.0.1", done));

  const outside: string[] = [];
  shell.openExternal = async (url) => void outside.push(url);
  const win = new BrowserWindow({ width: 1000, height: 700 });
  await win.loadURL("data:text/html,<textarea autofocus></textarea>");
  let last: PageNow | null = null;
  const browser = macBrowser({
    hub: `http://hub.test:${port}`,
    window: () => (win.isDestroyed() ? undefined : win),
    onChange: (now) => {
      last = now;
    },
    net,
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
        names["rebinds.test"] = ["::1", "127.0.0.1"];
        assert.deepEqual(await reaches(code, 150), [], code);
      }
    }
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
    names["turns.test"] = ["::1"];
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
