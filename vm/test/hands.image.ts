// The agent's mouse, keys and picture of the desktop, checked in the machine's own image:
//   docker build -t oryxa-vm . && docker run --rm --security-opt seccomp=unconfined \
//     --add-host one.example.com:127.0.0.1 --add-host two.example.com:127.0.0.1 \
//     --add-host three.example.org:127.0.0.1 \
//     -v "$PWD/test:/opt/oryxa-daemon/test:ro" oryxa-vm node /opt/oryxa-daemon/test/hands.image.ts
// `-e ONLY=typing` runs the checks whose names say so.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { createDaemonServer } from "../daemon/server.ts";

const ONE = "one.example.com";
const TWO = "two.example.com";
/** Unlike the other two, Chromium gives this one a process of its own. */
const FAR = "three.example.org";
const TOKEN = "t".repeat(32);

// Two sites of our own. A page tells what reached it, and where its corner is on the screen.
const did: string[] = [];
const PAGES: Record<string, string> = {
  "/": `<style>*{margin:0}body{height:3000px}button,input,select,iframe{position:absolute;width:200px;height:60px;border:0}</style>
    <button style="left:100px;top:60px" onclick="tell('near',event)" ondblclick="tell('twice',event)" oncontextmenu="tell('right',event)">Near</button>
    <button style="left:100px;top:1100px" onclick="tell('far',event)">Far</button>
    <input style="left:100px;top:150px" aria-label="Words" oninput="tell('words:'+value,event)">
    <select style="left:100px;top:240px" onchange="tell('chose',event)"><option>a<option>b<option>c<option>d</select>
    <div style="position:absolute;left:100px;top:330px;width:300px;height:60px;background:#ccc" onmousedown="tell('down',event)" onmouseup="tell('up:'+event.offsetX,event)">Drag</div>
    <iframe src="http://${TWO}/inside" style="left:500px;top:60px"></iframe>
    <iframe srcdoc="<body onclick=&quot;parent.tell('own',event)&quot;>Own" style="left:500px;top:150px"></iframe>`,
  "/inside": `<style>*{margin:0}button,input{display:block;width:200px;height:30px}</style>
    <button onclick="tell('inside',event)">Inside</button><input oninput="tell('inside:'+value,event)">`,
  "/sign-in": `<style>*{margin:0}input{position:absolute;left:100px;width:200px;height:60px}</style>
    <input style="top:60px" aria-label="Name" oninput="tell('name:'+value,event)">
    <input style="top:150px" type="password" oninput="tell('secret',event)">`,
  "/filled": `<input type="password" value="hunter2">`,
  "/shown": `<input type="password" name="user_password" value="hunter2"><script>document.querySelector("input").type = "text"</script>`,
  "/long": `<style>*{margin:0}</style><textarea style="width:600px;height:300px" oninput="count(event)"></textarea>
    <script>let n = 0; function count(event) { if (++n % 10 === 0) tell('typed:' + Date.now(), event) }</script>`,
  "/hop": `<style>*{margin:0}input,iframe{position:absolute;left:100px;width:200px;height:60px;border:0}</style>
    <input style="top:60px" aria-label="Code" oninput="tell('code:'+value,event);if(value.length===3)word.focus()">
    <input style="top:150px" type="password" id="word" oninput="tell('secret:'+value,event)">
    <input style="top:240px" aria-label="Note" oninput="tell('note:'+value,event);if(value.length===3)far.contentWindow.focus()">
    <iframe id="far" src="http://${FAR}/takes" style="top:330px"></iframe>`,
  "/takes": `<input id="it" oninput="tell('taken:'+value,event)"><script>onfocus = () => it.focus()</script>`,
  "/form": `<style>*{margin:0}input{width:300px;height:60px}</style>
    <form action="http://${FAR}/next"><input aria-label="Find" oninput="tell('find:'+value,event)"></form>`,
  "/next": `<input autofocus oninput="tell('next:'+value,event)">`,
  "/again": `<form action="/kept"><input autofocus oninput="tell('find:'+value,event)"></form>`,
  "/kept": `<input autofocus oninput="tell('next:'+value,event)"><input type="password" value="hunter2">`,
  "/shadows": `<style>*{margin:0}div{position:absolute;left:100px;width:200px;height:60px}</style>
    <div id="open" style="top:60px"></div><div id="closed" style="top:150px"></div><div style="top:240px"><iframe src="http://${FAR}/blank"></iframe></div>
    <script>for (const mode of ["open", "closed"]) document.getElementById(mode).attachShadow({ mode }).innerHTML = '<iframe src="http://${FAR}/inside" style="border:0;width:200px;height:60px"></iframe>'</script>`,
  "/blank": `<style>*{margin:0}iframe{border:0;width:200px;height:60px}</style>
    <iframe srcdoc="<style>*{margin:0}</style><input style='width:200px;height:60px' oninput=&quot;parent.tell('blank:'+value,event)&quot;>"></iframe>`,
};
const SCRIPT = `<script>
  function tell(what, event) { fetch('/did?' + encodeURIComponent(what + (event.isTrusted ? '' : ' (made up)'))) }
  onload = onresize = () => { document.title = 'corner ' + (screenX + (outerWidth - innerWidth * devicePixelRatio) / 2) + ' ' + (screenY + outerHeight - innerHeight * devicePixelRatio) }
</script>`;
createServer((req, res) => {
  const { pathname, search } = new URL(req.url ?? "/", "http://any");
  if (pathname === "/did") did.push(decodeURIComponent(search.slice(1)));
  const page = PAGES[pathname];
  res.writeHead(page ? 200 : 204, { "content-type": "text/html" }).end(page && SCRIPT + page);
}).listen(80);

const daemon = await createDaemonServer({ port: 0, host: "127.0.0.1", daemonToken: TOKEN });
type Answer = Record<string, unknown> & { error?: string; picture?: string; held?: string; url?: string; title?: string };
const post = async (path: string, body: object) => {
  const answer = await fetch(daemon.url + path, {
    method: "POST",
    headers: { "x-daemon-token": TOKEN, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: answer.status, ...((await answer.json()) as Answer) };
};
const use = (action: string, more: object = {}) => post("/browser/computer", { action, ...more });
/** What a person would do at the screen itself. */
const person = (...args: (string | number)[]) =>
  execFileSync("xdotool", args.map(String), {
    env: { ...process.env, DISPLAY: ":99", XAUTHORITY: "/home/vm/.oryxa/Xauthority" },
    stdio: "pipe",
  });

let corner = { x: 0, y: 0 };
const open = async (path: string) => {
  const { title, error } = await post("/browser/open", { url: `http://${ONE}${path}` });
  assert.equal(error, undefined);
  const [, x, y] = (title ?? "").split(" ").map(Number);
  // A page that has only just loaded may not know yet how large its window is.
  if (x !== undefined && y !== undefined && y > 0) corner = { x, y };
};
/** A place on the page, as one on the screen. */
const at = (x: number, y: number) => ({ x: Math.round(corner.x + x), y: Math.round(corner.y + y) });
const told = async (what: string) => {
  for (let i = 0; i < 40; i++, await delay(50)) if (did.includes(what)) return;
  throw new Error(`Never told: ${what}. Told: ${did.join(", ")}`);
};
const refused = (answer: Answer, why: RegExp) => {
  assert.equal(answer.status, 400, "it was done");
  assert.match(answer.error ?? "", why);
};

let failed = 0;
const check = async (name: string, body: () => Promise<unknown>) => {
  if (!name.includes(process.env.ONLY ?? "")) return;
  did.length = 0;
  const from = Date.now();
  try {
    await body();
    console.log(`ok    ${name} (${Date.now() - from} ms)`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL  ${name}\n      ${error instanceof Error ? error.message : error}`);
    if (process.env.PICTURES) {
      const { picture } = await use("look");
      if (picture) writeFileSync(`${process.env.PICTURES}/${name.replace(/\W+/g, "-")}.jpg`, Buffer.from(picture, "base64"));
    }
  }
};
/** Waits for a window, and for what is drawn in it. */
const shows = async (name: string) => {
  for (let i = 0; i < 100; i++, await delay(100)) {
    try {
      person("search", "--onlyvisible", "--name", name);
      return await delay(2_000);
    } catch {}
  }
  throw new Error(`Never opened: ${name}`);
};

// First: a click may come before the desktop is drawn.
await check("Files opens from the dock, and takes the mouse and the keys", async () => {
  rmSync("/workspace/By hand", { recursive: true, force: true });
  await use("click", { x: 696, y: 752 });
  await shows("^Files$");
  await use("click", { x: 480, y: 400 });
  await use("press", { keys: "Control+Shift+n" });
  await delay(1_000);
  await use("press", { keys: "Control+a" });
  await use("type", { text: "By hand" });
  await use("press", { keys: "Enter" });
  await delay(500);
  assert.ok(existsSync("/workspace/By hand"));
  refused(await use("type", { text: "é" }), /US keyboard/);
});

await check("a look shows the desktop, and does not start the browser", async () => {
  const { picture, url } = await use("look");
  const bytes = Buffer.from(picture ?? "", "base64");
  assert.deepEqual([...bytes.subarray(0, 3)], [0xff, 0xd8, 0xff]);
  assert.ok(bytes.length > 10_000 && bytes.length < 400_000, `${bytes.length} bytes`);
  assert.equal(url, undefined);
  assert.throws(() => execFileSync("pgrep", ["-f", "chrome"]), "no such program");
});

await check("Terminal takes the mouse, never the keys", async () => {
  await use("click", { x: 640, y: 752 });
  await shows("^Terminal$");
  assert.equal((await use("click", { x: 800, y: 400 })).status, 200);
  refused(await use("type", { text: "id\n" }), /use bash/);
  refused(await use("press", { keys: "Enter" }), /use bash/);
});

await open("/");
await check("a page takes the mouse only for the site that is named", async () => {
  refused(await use("click", at(200, 90)), /on one\.example\.com/);
  refused(await use("click", { ...at(200, 90), site: TWO }), /on one\.example\.com/);
  assert.deepEqual(did, []);
  await use("click", { ...at(200, 90), site: ONE });
  await told("near");
  await use("double_click", { ...at(200, 90), site: ONE });
  await told("twice");
});

await check("and a part of it that is another site's only for that one", async () => {
  refused(await use("click", { ...at(600, 75), site: ONE }), /on two\.example\.com/);
  refused(await use("drag", { ...at(200, 360), toX: at(600, 0).x, toY: at(0, 75).y, site: ONE }), /on two\.example\.com/);
  assert.deepEqual(did, []);
  await use("click", { ...at(600, 75), site: TWO });
  await told("inside");
  await use("click", { ...at(600, 165), site: ONE });
  await told("own");
});

await check("the keys go where the page has them, by the same rule", async () => {
  await use("click", { ...at(200, 180), site: ONE });
  refused(await use("type", { text: "x" }), /Name the site/);
  await use("type", { text: "Olá 你", site: ONE });
  await told("words:Olá 你");
  await use("press", { keys: "Control+a", site: ONE });
  await use("press", { keys: "b", site: ONE });
  await told("words:b");
  await use("click", { ...at(600, 105), site: TWO });
  did.length = 0;
  refused(await use("type", { text: "x", site: ONE }), /on two\.example\.com/);
  await use("type", { text: "y", site: TWO });
  await told("inside:y");
});

await check("neither reaches the browser's own bar", async () => {
  refused(await use("click", { x: corner.x + 400, y: corner.y - 15, site: ONE }), /own bar/);
  await use("click", { ...at(900, 500), site: ONE });
  await use("press", { keys: "Control+l", site: ONE });
  await use("type", { text: `${TWO}\n`, site: ONE });
  const { url } = await use("press", { keys: "F12", site: ONE });
  assert.equal(url, `http://${ONE}/`);
});

await check("a drag is one, and a list the browser draws is left alone", async () => {
  await use("drag", { ...at(150, 360), toX: at(350, 0).x, toY: at(0, 360).y, site: ONE });
  await told("down");
  await told("up:250");
  await use("click", { ...at(200, 270), site: ONE });
  await delay(300);
  refused(await use("click", { ...at(200, 330), site: ONE }), /browser_act/);
  assert.ok(!did.includes("chose"));
  await use("press", { keys: "Escape", site: ONE });
});

await check("a place further down the page, and on one made larger", async () => {
  await use("scroll", { ...at(900, 300), amount: 10, site: ONE });
  await use("click", { ...at(200, 130), site: ONE });
  await told("far");
  await use("scroll", { ...at(900, 300), amount: -30, site: ONE });
  person("key", "ctrl+equal");
  await delay(800);
  did.length = 0;
  const { title } = await use("look");
  assert.match(title ?? "", /^corner -?0/);
  // At 110% these two are on the other site's part and on the button; at 100% they are on neither.
  refused(await use("click", { ...at(760, 90), site: ONE }), /on two\.example\.com/);
  await use("click", { ...at(320, 100), site: ONE });
  await told("near");
  person("key", "ctrl+0");
  await delay(500);
});

await check("never types into a field for a password", async () => {
  await open("/sign-in");
  await use("click", { ...at(200, 90), site: ONE });
  await use("type", { text: "sam", site: ONE });
  await told("name:sam");
  refused(await use("type", { text: "sam\thunter2", site: ONE }), /Tab by itself/);
  await use("press", { keys: "Tab", site: ONE });
  refused(await use("type", { text: "hunter2", site: ONE }), /Never type a password/);
  refused(await use("press", { keys: "h", site: ONE }), /Never type a password/);
  assert.ok(!did.includes("secret"));
});

await check("shows nothing while one is filled in, nor the browser's settings", async () => {
  await open("/filled");
  const { held, picture } = await use("look");
  assert.match(held ?? "", /password/);
  assert.equal(picture, undefined);
  refused(await use("click", { ...at(300, 300), site: ONE }), /password/);
  person("key", "ctrl+l", "sleep", 0.3, "type", "chrome://settings\n");
  await delay(2_000);
  const settings = await use("look");
  assert.match(settings.held ?? "", /settings/);
  assert.equal(settings.picture, undefined);
});

await check("typing asks of every letter where it goes: a field that hands on the keys", async () => {
  await open("/hop");
  await delay(500);
  await use("click", { ...at(200, 90), site: ONE });
  const answer = await use("type", { text: "123456", site: ONE });
  refused(answer, /^Only the first 3 characters went in\. Never type a password/);
  await told("code:123");
  await use("click", { ...at(200, 270), site: ONE });
  refused(await use("type", { text: "hello", site: ONE }), /^Only the first 3 .* on three\.example\.org/);
  await told("note:hel");
  await delay(300);
  assert.deepEqual(did.filter((what) => /secret|taken/.test(what)), []);
});

await check("typing stops at a page that Enter led to", async () => {
  await open("/form");
  for (let i = 0; i < 4; i++) {
    await use("click", { ...at(100, 30), site: ONE });
    refused(await use("type", { text: "tea\npay 100", site: ONE }), /^Only the first 4 .* on three\.example\.org/);
    await delay(200);
    await open("/form");
  }
  // One of the same site, where a password is filled in.
  await open("/again");
  await use("click", { ...at(20, 10), site: ONE });
  refused(await use("type", { text: "tea\nmore", site: ONE }), /^Only the first 4 .*password/);
  assert.deepEqual(did.filter((what) => what.startsWith("next")), []);
});

await check("typing goes by the frame that has the keys, whatever hides it", async () => {
  await open("/shadows");
  await delay(500);
  for (const [y, field] of [
    [105, "open"],
    [195, "closed"],
  ] as const) {
    await use("click", { ...at(200, y), site: FAR });
    refused(await use("type", { text: "pay", site: ONE }), /on three\.example\.org/);
    assert.deepEqual(did, [], field);
    await use("type", { text: "ok", site: FAR });
    await told("inside:ok");
    did.length = 0;
  }
  // One without an address, in another site's part, is that other site's.
  await use("click", { ...at(200, 270), site: FAR });
  refused(await use("type", { text: "pay", site: ONE }), /on three\.example\.org/);
  await use("type", { text: "ok", site: FAR });
  await told("blank:ok");
});

/** When each tenth letter reached the page. */
const letters = () => did.flatMap((what) => (what.startsWith("typed:") ? [Number(what.slice(6))] : []));
await check("typing in a page ends as the person takes over, or stops it", async () => {
  for (const end of ["taken over", "stopped", "hung up"]) {
    await open("/long");
    did.length = 0;
    await use("click", { ...at(300, 100), site: ONE });
    const gone = new AbortController();
    const typing = fetch(`${daemon.url}/browser/computer`, {
      method: "POST",
      signal: gone.signal,
      headers: { "x-daemon-token": TOKEN, "content-type": "application/json" },
      body: JSON.stringify({ action: "type", text: "x".repeat(500), site: ONE, id: "step-1" }),
    }).catch(() => undefined);
    for (let i = 0; i < 100 && !letters().length; i++) await delay(20);
    if (end === "taken over") await post("/browser/control", { control: "person" });
    else if (end === "stopped") await use("stop", { id: "step-1" });
    else gone.abort();
    const over = Date.now();
    await typing;
    await delay(1_000);
    await post("/browser/control", { control: "agent" });
    const [last = 0] = letters().slice(-1);
    assert.ok(letters().length > 0 && letters().length < 100, `${end}: ${letters().length * 10} letters`);
    assert.ok(last < over + 150, `${end}: still typing ${last - over} ms later`);
  }
});

await check("a right click leaves no menu of the browser's own over the page", async () => {
  await open("/");
  await use("right_click", { ...at(200, 90), site: ONE });
  await told("right");
  // Near the top: a longer menu, as Chrome's is, opens upwards where it does not fit below.
  await use("right_click", { ...at(900, 60), site: ONE });
  await use("click", { ...at(930, 90), site: ONE }).then(({ error }) => assert.equal(error, undefined));
  // The person's own right click has it again.
  await delay(1_000);
  const under = (place: { x: number; y: number }) =>
    /WINDOW=\d+/.exec(person("mousemove", place.x, place.y, "getmouselocation", "--shell").toString())?.[0];
  const page = under(at(930, 90));
  person("mousemove", at(900, 60).x, at(900, 60).y, "click", 3);
  for (let i = 0; i < 50 && under(at(930, 90)) === page; i++) await delay(100);
  refused(await use("click", { ...at(930, 90), site: ONE }), /browser's own/);
  person("key", "Escape");
});

await check("a password shown as plain text is still one", async () => {
  await open("/shown");
  const { held, picture } = await use("look");
  assert.match(held ?? "", /password/);
  assert.equal(picture, undefined);
});

await check("typing in Files ends as the person takes over", async () => {
  rmSync("/workspace/Typed", { recursive: true, force: true });
  await use("click", { x: 696, y: 752 });
  await shows("^Files$");
  await use("click", { x: 480, y: 400 });
  await use("press", { keys: "Control+Shift+n" });
  await delay(1_000);
  await use("press", { keys: "Control+a" });
  const typing = use("type", { text: "Typed by the agent ".repeat(20) });
  await delay(1_200);
  await post("/browser/control", { control: "person" });
  assert.throws(() => execFileSync("pgrep", ["-x", "xdotool"]), "it still types");
  await delay(300);
  assert.throws(() => execFileSync("pgrep", ["-x", "xdotool"]), "it types again");
  const { status, error } = await typing;
  assert.equal(status, 409, error);
  await post("/browser/control", { control: "agent" });
  person("key", "Escape");
});

await check("does nothing while the person has it", async () => {
  await post("/browser/control", { control: "person" });
  assert.equal((await use("look")).status, 409);
  await post("/browser/control", { control: "agent" });
});

await check("says what is wrong with a step", async () => {
  refused(await use("click", { x: 1280, y: 10 }), /1280 wide/);
  refused(await use("press", { keys: "super+r" }), /no such key/);
  refused(await use("scroll", { x: 1, y: 1, amount: 0 }), /how far/);
  refused(await use("type", { text: "a".repeat(501) }), /up to 500 characters/);
  refused(await use("fly"), /no such action/);
});

await daemon.close();
console.log(failed ? `${failed} failed` : "all ok");
process.exit(failed ? 1 : 0);
