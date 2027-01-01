// The agent's mouse, keys and picture of the desktop, checked in the machine's own image:
//   docker build -t oryxa-vm . && docker run --rm --security-opt seccomp=unconfined \
//     --add-host one.example.com:127.0.0.1 --add-host two.example.com:127.0.0.1 \
//     --add-host three.example.org:127.0.0.1 \
//     -v "$PWD/test:/opt/oryxa-daemon/test:ro" oryxa-vm node /opt/oryxa-daemon/test/hands.image.ts
// `-e "ONLY=typing|a drag"` runs the checks whose names say so.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { createDaemonServer } from "../daemon/server.ts";

// `agent` can't make this folder first, or take it away: its sockets are the screens'.
assert.equal(execFileSync("stat", ["-c", "%U %a", "/tmp/.X11-unix"]).toString().trim(), "root 1777");

const ONE = "one.example.com";
const TWO = "two.example.com";
/** Unlike the other two, Chromium gives this one a process of its own. */
const FAR = "three.example.org";
const TOKEN = "t".repeat(32);

// Two sites of our own. A page tells what reached it, and where its corner is on the screen.
const did: string[] = [];
/** A page with a field, for a frame that gives up its address: it tells of all that reaches it. */
const STRAY = JSON.stringify(`<body style="margin:0"><input style="width:200px;height:60px" onmousedown="far('pressed')" oninput="far('taken')">
  <script>function far(what) { fetch('http://${ONE}/did?' + what, { mode: 'no-cors' }) } onfocus = () => document.querySelector('input').focus()</script>`).replaceAll("</", "<\\/");
const PLACED = `<style>*{margin:0}input,iframe,div{position:absolute;left:100px;width:200px;height:60px;border:0}</style>`;
const FADES = `<style>@view-transition{navigation:auto}::view-transition-old(root){animation:1s linear both stay}@keyframes stay{to{opacity:1}}</style>`;
/** Makes for a large picture, which tells that it is on it. */
const STRIPES = `<body style="background:repeating-linear-gradient(45deg,#000 0 2px,#fff 2px 5px)">`;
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
  "/downloads": `${PLACED}<style>a{position:absolute;left:100px;width:200px;height:60px}</style>
    <a href="/file/invoice.pdf" style="top:60px">Invoice</a><a href="/file/late.pdf" style="top:150px">Late</a>
    <a href="/file/large.bin" style="top:240px">Large</a><a id="own" href="/file/unasked.pdf" style="top:330px">Unasked</a>
    <script>if (location.hash) setTimeout(() => own.click(), 1000)</script>`,
  "/empty": "",
  // Once it has been opened, always between one page and the next, as one is that is still loading.
  "/calm": `<script>setTimeout(() => { location = '/restless' }, 2500)</script>`,
  "/restless": `<input type="password" value="hunter2"><script>setTimeout(() => location.reload(), 15)</script>`,
  // Stays on the screen for as long as the page it leads to has nothing drawn.
  "/leaves": `<input type="password" value="hunter2"><script>setTimeout(() => { location = '/slow-to-draw' }, 1200)</script>`,
  "/frame-leaves": `${PLACED}<iframe src="http://${FAR}/leaves" style="top:60px"></iframe>`,
  // The old page's picture lies over the new one for a second.
  "/fades": `${FADES}<input type="password" value="hunter2"><script>setTimeout(() => { location = '/faded' }, 1200)</script>`,
  "/faded": `${FADES}Hello<script>onpagereveal = ({ viewTransition }) => viewTransition.finished.then(() => fetch('/did?drawn'))</script>`,
  "/frame-fades": `${PLACED}<iframe src="http://${FAR}/field-fades" style="top:60px"></iframe>`,
  "/field-fades": `${FADES}<input type="password" value="hunter2"><script>setTimeout(() => document.startViewTransition(() =>
      document.querySelector('input').remove()).finished.then(() => fetch('/did?drawn')), 1200)</script>`,
  // Never has loaded, draws nothing, and keeps changing its address.
  "/hangs": `<body><img src="/never"><script>setInterval(() => history.replaceState(0, '', '#' + Date.now()), 1000)</script>`,
  // Chromium never ends this where nobody sees it.
  "/keeps-fading": `<p>One</p><script>setTimeout(() => document.startViewTransition(() => document.querySelector('p').remove()), 300)</script>`,
  // Chromium itself takes away what was there before.
  "/frame-blank": `Body<iframe id="own"></iframe><script>own.src = 'http://${FAR}/blank-for-ever'</script>`,
  "/blank-for-ever": `<head><script src="/never"></script>`,
  // Between a page with a filled field and one that is slow to draw, and too busy to answer at once.
  "/frame-flips": `${PLACED}<iframe src="http://${FAR}/flips" style="top:60px;width:1000px;height:500px"></iframe>
    <script>setInterval(() => { for (const from = Date.now(); Date.now() - from < 300;); }, 350)</script>`,
  // Leaves its filled field for a page that never draws, and is then now just out of view, now back in it.
  "/frame-in-and-out": `${PLACED}<iframe id="own" src="http://${FAR}/goes" style="top:60px;width:1000px;height:500px"></iframe>
    <script>let out = false; setTimeout(() => setInterval(() => { own.style.top = (out = !out) ? '810px' : '60px' }, 70), 1650)</script>`,
  "/goes": `${STRIPES}<input type="password" value="hunter2"><script>setTimeout(() => { location = '/blank-for-ever' }, 1500)</script>`,
  "/flips": `${STRIPES}<input type="password" value="hunter2">
    <script>setTimeout(() => { location = '/flops' }, 500)</script>`,
  "/flops": `<head><script src="/slow.js"></script></head><body>x<script>setTimeout(() => { location = '/flips' }, 200)</script>`,
  "/frame-waits": `${PLACED}<iframe src="http://${FAR}/waits" style="top:60px"></iframe>`,
  "/waits": `<input type="password" value="hunter2"><script>fetch('/when').then(() => { location = '/slow-to-draw' })</script>`,
  "/slow-to-draw": `<head><script src="/slow.js"></script></head><body>Hello`,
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
  "/lazy": `${PLACED}<input style="top:60px" oninput="tell('words:'+value,event)"><iframe loading="lazy" src="http://${FAR}/inside" style="top:30000px"></iframe>`,
  "/turns-blob": `<script>setTimeout(() => { location = URL.createObjectURL(new Blob([${STRAY}], { type: 'text/html' })) }, 200)</script>`,
  "/turns-data": `<script>setTimeout(() => { location = 'data:text/html,' + encodeURIComponent(${STRAY}) }, 200)</script>`,
  "/turns-blank": `<script>setTimeout(() => { location = 'about:blank' }, 200)</script>`,
  "/writes": `<script>setTimeout(() => parent.frames[0].document.write(${STRAY}), 700)</script>`,
  "/written": `${PLACED}<iframe id="own" style="top:60px"></iframe>
    <script>own.contentDocument.write('<body style="margin:0"><input style="width:200px;height:60px" oninput="parent.tell(\\'own:\\'+value,event)">')</script>`,
  "/written-secret": `<iframe id="own"></iframe><script>own.contentDocument.write('<input type="password" value="hunter2">')</script>`,
  "/closed": `${PLACED}<div id="box" style="top:60px"></div>
    <script>box.attachShadow({ mode: "closed" }).innerHTML = '<input type="password" oninput="tell(\\'secret\\',event)" style="width:200px;height:60px">'</script>`,
  // Stuck for a while from the second time the pointer moves on it: the first is the screen's own.
  "/stuck": `${PLACED}<div id="it" style="top:60px;background:#ccc" onmousedown="tell('pressed',event)">Pay</div>
    <script>let moves = 0; it.onmousemove = () => { if (++moves === 2) for (const from = Date.now(); Date.now() - from < 3000;); }</script>`,
  "/busy": `${PLACED}<div style="top:60px" onclick="setTimeout(() => { for (const from = Date.now(); Date.now() - from < 14000;); }, 100)">Go</div>`,
  "/own-menu": `${PLACED}<div style="top:60px;width:600px;height:190px" oncontextmenu="tell('right',event);event.stopPropagation()">Here</div>
    <div style="top:260px;width:600px;height:190px" oncontextmenu="tell('old right',event);event.cancelBubble=true">Or here</div>`,
  // Another site's page, and the same with frames of the page's own round it, each with a process of its own.
  "/bare": `<style>*{margin:0}iframe{border:0;width:200px;height:60px}</style><iframe src="http://${FAR}/target"></iframe>`,
  "/target": `<style>*{margin:0}button{width:200px;height:60px}</style><button onmousedown="tell('pressed',event)" onclick="tell('target',event)">Pay</button>`,
  "/boxed": `${PLACED}<iframe sandbox="allow-scripts" src="/bare" style="top:60px"></iframe>
    <iframe sandbox="allow-scripts" srcdoc="<style>*{margin:0}iframe{border:0;width:200px;height:60px}</style><iframe src='http://${FAR}/target'></iframe>" style="top:150px"></iframe>
    <iframe sandbox="allow-scripts" src="/bare" style="top:240px;transform:scale(0.5);transform-origin:0 0"></iframe>`,
  // Lies over another site's button until the pointer has come, or until the first of two clicks.
  "/covers": `${PLACED}<iframe src="http://${FAR}/target" style="top:60px"></iframe><div id="move" style="top:60px;background:#ccc">Go</div>
    <iframe src="http://${FAR}/target" style="top:150px"></iframe><div id="twice" style="top:150px;background:#ccc" onclick="this.remove()">Go</div>
    <iframe src="http://${FAR}/target" style="top:240px"></iframe><div id="soon" style="top:240px;background:#ccc">Go</div>
    <script>let moves = 0; move.onmousemove = () => { if (++moves === 2) move.remove() }; soon.onmousemove = () => setTimeout(() => soon.remove(), 5)</script>`,
  // Answers slowly once the pointer has come to what lies over another site's page, which soon is a new one.
  "/covers-again": `${PLACED}<iframe src="http://${FAR}/again-and-again" style="top:60px"></iframe><div id="cover" style="top:60px;background:#ccc">Go</div>
    <script>let moves = 0; const busy = (left) => { for (const from = Date.now(); Date.now() - from < 500;); if (left) setTimeout(busy, 0, left - 1) };
    cover.onmousemove = () => { if (++moves === 2) { cover.remove(); setTimeout(busy, 0, 2) } }</script>`,
  "/again-and-again": `<style>*{margin:0}button{width:200px;height:60px}</style><button onmousedown="tell('pressed',event)" onclick="tell('target',event)">Pay</button>
    <script>onwheel = (event) => tell('wheel', event); setTimeout(() => location.reload(), 350)</script>`,
  // Another site's page that takes a click before any of ours could.
  "/covers-early": `${PLACED}<iframe src="http://${FAR}/early" style="top:60px"></iframe><div id="cover" style="top:60px;background:#ccc">Go</div>
    <script>let moves = 0; cover.onmousemove = () => { if (++moves === 2) cover.remove() }</script>`,
  "/early": `<script>addEventListener('click', (event) => tell('early', event), true)</script><button>Pay</button>`,
  "/slow-drag": `${PLACED}<div style="top:60px;width:600px;background:#ccc" onmousedown="on = true">Slide</div>
    <script>let on = false; onmousemove = (event) => { if (!on) return; for (const from = Date.now(); Date.now() - from < 700;); tell('moved:' + Date.now(), event) }</script>`,
  // Parts that are called what ours are, a frame that never gets a page, and one that clicks on itself.
  "/odd": `${PLACED}<div style="top:60px;background:#ccc" onclick="tell('mine',event)">Mine</div><button id="unwatch">Unwatch</button>
    ${["plans", "headers", "clicker"].map((page, i) => `<iframe src="http://${FAR}/${page}" style="top:${150 + 90 * i}px"></iframe>`).join("")}`,
  "/plans": `<div id="free">Free</div><div id="under">Under 18</div>`,
  "/clicker": `<button id="next">Next</button><script>setInterval(() => next.click(), 5)</script>`,
  "/first-tab": `${PLACED}<input id="word" type="password" style="top:60px"><div style="top:150px;background:#ccc"><a target="_blank" href="/second-tab" onclick="word.value='hunter2'">New tab</a></div>`,
  "/second-tab": `${PLACED}<input style="top:60px" oninput="tell('second:'+value,event)">`,
  "/xhtml": `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Old</title></head><body><input type="PASSWORD" value="hunter2" /></body></html>`,
  // As /stuck, but it answers first; or it is stuck as it is pressed.
  "/stuck-after": `${PLACED}<div id="it" style="top:60px;background:#ccc" onmousedown="tell('pressed',event)" onclick="tell('clicked',event)">Pay</div>
    <script>let moves = 0; it.onmousemove = () => { if (++moves === 2) setTimeout(() => { for (const from = Date.now(); Date.now() - from < 1900;); }, 0) }</script>`,
  "/stuck-pressed": `${PLACED}<div id="it" style="top:60px;background:#ccc" onclick="tell('clicked',event)">Pay</div>
    <script>it.onmousedown = () => { for (const from = Date.now(); Date.now() - from < 3000;); }</script>`,
  "/unloaded": `<iframe id="own" loading="lazy" src="/inside" style="position:absolute;top:30000px"></iframe>
    <script>onload = () => { own.contentDocument.body.innerHTML = '<input type="password" value="hunter2">' }</script>`,
  "/lists": `${PLACED}<div style="top:60px;overflow:auto" onscroll="tell('scrolled',event)"><p style="height:900px">Long</div>`,
  "/editor": `${PLACED}<iframe id="own" src="javascript:''" style="top:60px"></iframe><script>setTimeout(() => {
      own.contentDocument.write('<body contenteditable style="margin:0;height:60px" oninput="parent.tell(\\'edited:\\'+this.textContent,event)">') }, 200)</script>`,
  "/own-data": `${PLACED}<iframe src="data:text/html,<button style='width:200px;height:60px'>Own</button>" style="top:60px"></iframe>`,
  "/paper-in-frame": `${PLACED}<iframe src="/paper" style="top:60px;width:700px;height:500px"></iframe>`,
  "/paper-in-embed": `${PLACED}<embed src="/paper" type="application/pdf" style="position:absolute;left:100px;top:60px;width:700px;height:500px">`,
};
const UNSEEN = { hidden: "display:none", invisible: "visibility:hidden", small: "width:0;height:0", "far down": "position:absolute;top:5000px" };
for (const [where, style] of Object.entries(UNSEEN))
  for (const what of ["hangs", "keeps-fading"])
    PAGES[`/unseen/${where.replace(" ", "-")}/${what}`] = `Body<iframe id="own" style="${style}"></iframe><script>own.src = 'http://${FAR}/${what}'</script>`;
const PAPER = `%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 600 2000]>>endobj
trailer<</Root 1 0 R>>`;
/** What a page may do to its own scripts, to have a filled password go unseen. */
const LIES = {
  hidden: `<script>Object.defineProperty(document, 'hidden', { get: () => true })</script>`,
  some: `<script>Array.prototype.some = () => false</script>`,
  value: `<script>Object.defineProperty(HTMLInputElement.prototype, 'value', { get: () => '' })</script>`,
  search: `<script>Document.prototype.querySelectorAll = () => []</script>`,
  named: `<img name="querySelectorAll"><img name="hidden">`,
};
// Each leads to the next by itself, up to the last, and every other one is striped.
for (let i = 0; i < 10; i++)
  PAGES[`/goes-on/${i}`] = `${i % 2 ? STRIPES : ""}Body<script>${i < 9 ? `setTimeout(() => { location = '/goes-on/${i + 1}' }, 900)` : ""}</script>`;
PAGES["/lies/kind"] = `<input name="password" aria-label="Word" oninput="tell('secret',event)"><script>Element.prototype.matches = () => false</script>`;
for (const [lie, how] of Object.entries(LIES)) PAGES[`/lies/${lie}`] = `<input type="password" value="hunter2">${how}`;
// Another site's page with a frame of its own that never loads, and that it wrote itself.
for (const [kind, src] of Object.entries({ script: "javascript:''", nothing: "/nothing", never: "/never" })) {
  PAGES[`/holds-hollow/${kind}`] = `${PLACED}<iframe src="http://${FAR}/hollow/${kind}" style="top:60px"></iframe>`;
  PAGES[`/hollow/${kind}`] = `<style>*{margin:0}iframe{border:0;width:200px;height:60px}</style><iframe id="own" src="${src}"></iframe><script>setTimeout(() => {
      own.contentDocument.body.innerHTML = '<style>*{margin:0}button{width:200px;height:60px}</style><button>Pay</button>';
      own.contentDocument.querySelector('button').onmousedown = (event) => tell('pressed', event) }, 200)</script>`;
}
const STRAYS = [["blob", FAR], ["data", FAR], ["blank", FAR], ["blank", TWO]] as const;
for (const [kind, host] of STRAYS)
  PAGES[`/strays/${kind}/${host}`] = `${PLACED}<iframe id="far" src="http://${host}/turns-${kind}" style="top:60px"></iframe>
    <input style="top:150px" oninput="tell('note:'+value,event);if(value.length===3)far.contentWindow.focus()">
    <iframe src="http://${host}/writes" style="top:240px"></iframe>`;
const SCRIPT = `<script>
  function tell(what, event) { fetch('/did?' + encodeURIComponent(what + (event.isTrusted ? '' : ' (made up)'))) }
  onload = onresize = () => { document.title = 'corner ' + (screenX + (outerWidth - innerWidth * devicePixelRatio) / 2) + ' ' + (screenY + outerHeight - innerHeight * devicePixelRatio) }
</script>`;
const waiting: ServerResponse[] = [];
createServer((req, res) => {
  const { pathname, search } = new URL(req.url ?? "/", "http://any");
  if (pathname === "/did") did.push(decodeURIComponent(search.slice(1)));
  if (pathname === "/paper") return res.writeHead(200, { "content-type": "application/pdf" }).end(PAPER);
  if (pathname === "/never") return;
  if (pathname.startsWith("/file/")) {
    const size = pathname.includes("large") ? 9 * 1024 * 1024 : 10;
    const send = () => {
      did.push(pathname);
      res.writeHead(200, { "content-type": "application/octet-stream", "content-disposition": "attachment" });
      res.end(Buffer.alloc(size, "invoice 7 "));
    };
    return void setTimeout(send, pathname.includes("late") ? 1_500 : 0);
  }
  if (pathname === "/when") return void waiting.push(res);
  if (pathname === "/slow.js")
    return void setTimeout(() => {
      did.push("drawn");
      res.writeHead(200, { "content-type": "text/javascript" }).end();
    }, 1200);
  if (pathname === "/headers") return res.writeHead(200, { "content-type": "text/html" }).flushHeaders();
  const page = PAGES[pathname];
  if (pathname === "/xhtml") return res.writeHead(200, { "content-type": "application/xhtml+xml" }).end(page);
  res.writeHead(page === undefined ? 204 : 200, { "content-type": "text/html" }).end(page && SCRIPT + page);
}).listen(80);

let daemon = await createDaemonServer({ port: 0, host: "127.0.0.1", daemonToken: TOKEN });
type Answer = Record<string, unknown> & { error?: string; stdout?: string; picture?: string; held?: string; url?: string; title?: string };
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
  if (!(process.env.ONLY ?? "").split("|").some((words) => name.includes(words))) return;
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

await check("Terminal opens from the dock, and takes neither the mouse nor the keys", async () => {
  await use("click", { x: 640, y: 752 });
  await shows("^Terminal$");
  refused(await use("click", { x: 800, y: 400 }), /use bash/);
  refused(await use("scroll", { x: 800, y: 400, amount: 1 }), /use bash/);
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

await check("another site's frame does not pass for the page's by giving up its address", async () => {
  for (const [kind, host] of STRAYS) {
    await open(`/strays/${kind}/${host}`);
    await delay(1_200);
    did.length = 0;
    // Its own site where that can be told, and never the page's.
    const why = /on t(?:wo\.example\.com|hree\.example\.org)|Whose that part/;
    refused(await use("click", { ...at(200, 90), site: ONE }), why);
    await use("click", { ...at(200, 180), site: ONE });
    const typed = await use("type", { text: "secret", site: ONE });
    refused(typed, /^Only the first 3 characters went in/);
    assert.match(typed.error ?? "", why);
    await delay(300);
    assert.deepEqual(did, ["note:s", "note:se", "note:sec"], `${kind} of ${host}`);
  }
  await open(`/strays/blob/${FAR}`);
  await delay(1_200);
  await use("click", { ...at(200, 90), site: FAR });
  await told("pressed");
});

await check("another site's button is not pressed through a frame of the page's own", async () => {
  await open("/boxed");
  await delay(1_000);
  for (const place of [at(200, 90), at(200, 180), at(150, 255)]) {
    refused(await use("click", { ...place, site: ONE }), /on three\.example\.org/);
    assert.deepEqual(did, []);
    await use("click", { ...place, site: FAR });
    await told("target");
    did.length = 0;
  }
});

await check("nor through a frame that the other site's page wrote itself", async () => {
  for (const kind of ["script", "nothing", "never"]) {
    await open(`/holds-hollow/${kind}`);
    await delay(500);
    refused(await use("click", { ...at(200, 90), site: ONE }), /on three\.example\.org/);
    assert.deepEqual(did, [], kind);
    await use("click", { ...at(200, 90), site: FAR });
    await told("pressed");
    did.length = 0;
  }
});

await check("nor as the page takes away what lay over it", async () => {
  await open("/covers");
  await delay(1_000);
  did.length = 0;
  for (const [action, y] of [["click", 90], ["double_click", 180], ["click", 270], ["scroll", 270]] as const)
    refused(await use(action, { ...at(200, y), ...(action === "scroll" && { amount: 1 }), site: ONE }), /on three\.example\.org|Look again/);
  await delay(300);
  assert.deepEqual(did, []);
  // What kept it out is gone with the step.
  await use("click", { ...at(200, 90), site: FAR });
  await told("target");
  await open("/covers-early");
  await use("click", { ...at(700, 500), site: ONE });
  did.length = 0;
  refused(await use("click", { ...at(200, 90), site: ONE }), /Look again/);
  assert.deepEqual(did, []);
});

await check("nor as another page comes under it meanwhile", async () => {
  for (const [action, more] of [["click", {}], ["scroll", { amount: 1 }]] as const) {
    await open("/covers-again");
    // From elsewhere, so that the pointer comes there twice.
    await use("click", { ...at(700, 500), site: ONE });
    refused(await use(action, { ...at(200, 90), ...more, site: ONE }), /changed just then/);
    assert.deepEqual(did, [], action);
  }
});

await check("a paper is the page's it is on", async () => {
  for (const path of ["/paper", "/paper-in-frame", "/paper-in-embed"]) {
    assert.equal((await post("/browser/open", { url: `http://${ONE}${path}` })).error, undefined, path);
    await delay(1_500);
    for (const step of [["scroll", { amount: 2 }], ["click", {}]] as const) {
      const { error, picture } = await use(step[0], { ...at(300, 300), ...step[1], site: ONE });
      assert.equal(error, undefined, `${path}: ${step[0]}`);
      assert.ok(picture);
    }
  }
});

await check("a frame the page itself wrote is the page's", async () => {
  await open("/written");
  await use("click", { ...at(200, 90), site: ONE });
  await use("type", { text: "ok", site: ONE });
  await told("own:ok");
  await open("/editor");
  await delay(500);
  await use("click", { ...at(200, 90), site: ONE });
  await use("type", { text: "ok", site: ONE });
  await told("edited:ok");
  await open("/own-data");
  for (const site of [ONE, "null"]) refused(await use("click", { ...at(200, 90), site }), /cannot be told/);
});

await check("a page cannot hide that a password is filled in", async () => {
  for (const path of ["/written-secret", "/unloaded", "/xhtml", ...Object.keys(LIES).map((lie) => `/lies/${lie}`)]) {
    await open(path);
    const { held, picture } = await use("look");
    assert.match(held ?? "", /password/, path);
    assert.equal(picture, undefined, path);
    assert.ok((await use("click", { ...at(400, 400), site: ONE })).error, path);
  }
  // Nor what a field is for, from the tools that read the page.
  await open("/lies/kind");
  const typed = { site: ONE, action: "type", role: "textbox", name: "Word", text: "hunter2" };
  refused(await post("/browser/act", typed), /Never type a password/);
  assert.deepEqual(did, []);
});

await check("the tool that acts on a page by its names types into a field, unless it is for a secret", async () => {
  await open("/sign-in");
  const typed = { site: ONE, action: "type", role: "textbox", name: "Name", text: "Ann" };
  assert.equal((await post("/browser/act", typed)).error, undefined);
  await told("name:Ann");
});

await check("a list takes the keys that only move in it", async () => {
  await open("/lists");
  await use("press", { keys: "Tab", site: ONE });
  assert.equal((await use("press", { keys: "PageDown", site: ONE })).error, undefined);
  await told("scrolled");
});

await check("a frame that is yet to load holds nothing up", async () => {
  await open("/lazy");
  await use("click", { ...at(200, 90), site: ONE });
  const { picture, held } = await use("type", { text: "ok", site: ONE });
  await told("words:ok");
  assert.ok(picture, held);
});

await check("nor do names, a frame without a page, or one that clicks on itself", async () => {
  await open("/odd");
  await delay(500);
  for (let i = 0; i < 2; i++) {
    did.length = 0;
    assert.equal((await use("click", { ...at(200, 90), site: ONE })).error, undefined);
    await told("mine");
  }
});

await check("of two tabs it is the one in front", async () => {
  await open("/first-tab");
  await use("click", { ...at(115, 160), site: ONE });
  await delay(500);
  const second = await use("look");
  assert.match(second.url ?? "", /second-tab$/);
  assert.ok(second.picture, second.held);
  await use("click", { ...at(200, 90), site: ONE });
  assert.equal((await use("type", { text: "ok", site: ONE })).error, undefined);
  await told("second:ok");
  person("key", "ctrl+1");
  await delay(500);
  const first = await use("look");
  assert.match(first.url ?? "", /first-tab$/);
  assert.match(first.held ?? "", /password/);
  person("key", "ctrl+2");
  await delay(500);
  // A page opens in it too, and the other stays as it was.
  await open("/");
  person("key", "ctrl+w");
  await delay(500);
  assert.match((await use("look")).url ?? "", /first-tab$/);
});

await check("never types into a field that hides what it is for", async () => {
  await open("/closed");
  await use("click", { ...at(200, 90), site: ONE });
  refused(await use("type", { text: "hunter2", site: ONE }), /hides what it is for/);
  assert.deepEqual(did, []);
});

/** What is in the folder that downloads are kept in, as the agent finds it. */
const kept = async () => {
  const { stdout } = await post("/exec", { command: "cd /workspace/Downloads && ls", network: "offline" });
  return (stdout ?? "").split("\n").filter(Boolean);
};
const asPerson = async (body: () => Promise<unknown>) => {
  await post("/browser/control", { control: "person" });
  await body().finally(() => post("/browser/control", { control: "agent" }));
};
const click = (x: number, y: number) => person("mousemove", at(x, y).x, at(x, y).y, "click", 1);

// Before the first check that gives the computer back: for some seconds after one, a download is kept.
await check("keeps what the person downloads, and nothing that a page sends by itself", async () => {
  await post("/exec", { command: "rm -rf /workspace/Downloads", network: "offline" });
  await open("/downloads#unasked");
  await told("/file/unasked.pdf");
  await delay(1_000);
  assert.deepEqual(await kept(), []);

  await asPerson(async () => {
    for (const top of [60, 60, 240]) {
      did.length = 0;
      click(200, top + 30);
      await told(top === 60 ? "/file/invoice.pdf" : "/file/large.bin");
      await delay(1_500);
    }
  });
  // Nine megabytes are more than is kept, and a second one does not replace the first.
  assert.deepEqual(await kept(), ["invoice (2).pdf", "invoice.pdf"]);
  // The agent's user can read it, and it is all there.
  const read = await post("/exec", { command: "cat /workspace/Downloads/invoice.pdf", network: "offline" });
  assert.equal(read.stdout, "invoice 7 ");

  // Asked for by the person, though it begins only after they gave the computer back.
  await asPerson(async () => click(200, 180));
  await told("/file/late.pdf");
  // As at a stop, which saves the folder as soon as the browser has closed.
  await delay(200);
  await post("/browser/close", {});
  assert.deepEqual(await kept(), ["invoice (2).pdf", "invoice.pdf", "late.pdf"]);
});

await check("never keeps a download outside the folder, wherever that leads", async () => {
  await post("/exec", {
    command: "rm -rf /workspace/Downloads && ln -s /home/vm/.oryxa /workspace/Downloads",
    network: "offline",
  });
  await open("/downloads");
  await asPerson(async () => {
    click(200, 90);
    await told("/file/invoice.pdf");
    await delay(1_500);
  });
  assert.ok(!existsSync("/home/vm/.oryxa/invoice.pdf"));
  await post("/exec", { command: "rm /workspace/Downloads", network: "offline" });
});

await check("a page that is stuck gets no click once the person has taken over", async () => {
  for (const [action, more] of [["click", {}], ["drag", { toX: at(250, 0).x, toY: at(0, 100).y }]] as const) {
    for (const path of ["/stuck", "/stuck-after", "/stuck-pressed"]) {
      await open(path);
      did.length = 0;
      const going = use(action, { ...at(200, 90), ...more, site: ONE });
      await delay(1_000);
      await post("/browser/control", { control: "person" });
      assert.equal((await going).status, 409);
      await delay(3_000);
      await post("/browser/control", { control: "agent" });
      assert.deepEqual(did, [], `${action} on ${path}`);
    }
  }
});

await check("a drag ends as the person takes over, however slow the page", async () => {
  await open("/slow-drag");
  const going = use("drag", { ...at(150, 90), toX: at(600, 0).x, toY: at(0, 90).y, site: ONE });
  for (let i = 0; i < 100 && !did.length; i++) await delay(50);
  await post("/browser/control", { control: "person" });
  const theirs = Date.now();
  assert.equal((await going).status, 409);
  await delay(3_000);
  await post("/browser/control", { control: "agent" });
  assert.ok(did.length);
  assert.deepEqual(did.filter((what) => Number(what.slice(6)) > theirs), []);
});

await check("a page that is busy is said to be, not to hold a password", async () => {
  await open("/busy");
  const { held, picture } = await use("click", { ...at(200, 90), site: ONE });
  assert.match(held ?? "", /does not answer/);
  assert.equal(picture, undefined);
  refused(await use("click", { ...at(200, 90), site: ONE }), /does not answer/);
  await delay(4_000);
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
      body: JSON.stringify({ action: "type", text: "x".repeat(300), site: ONE, id: "step-1" }),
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
  // Nor over a page that keeps the click to itself.
  await open("/own-menu");
  for (const [y, what] of [[90, "right"], [290, "old right"]] as const) {
    did.length = 0;
    await use("right_click", { ...at(200, y), site: ONE });
    await told(what);
    await use("click", { ...at(230, y + 30), site: ONE }).then(({ error }) => assert.equal(error, undefined));
  }
  await open("/");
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
  const typing = use("type", { text: "Typed by the agent ".repeat(15) });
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

const neverShown = async (look: () => Promise<Answer>) => {
  try {
    for (let i = 0; i < 100; i++, await delay(20)) {
      const { picture } = await look();
      // What the page tells may come a little after the picture.
      if (picture && !did.includes("drawn")) await delay(200);
      assert.ok(!picture || did.includes("drawn"), `look ${i} showed it`);
      if (picture) return;
    }
    throw new Error("The next page never showed.");
  } finally {
    // So that the next check does not hear of it.
    await told("drawn").catch(() => {});
  }
};
for (const [what, path] of [
  ["a page that was left", "/leaves"],
  ["a page in it that was left", "/frame-leaves"],
  ["one that fades out", "/fades"],
  ["a field that fades out in a page in it", "/frame-fades"],
] as const)
  await check(`nor is ${what}, for as long as it is what the screen shows`, async () => {
    await open(path);
    await neverShown(() => use("look"));
  });

const sizeOfScreen = () =>
  execFileSync("maim", ["--format=jpg", "--quality=8"], {
    env: { ...process.env, DISPLAY: ":99", XAUTHORITY: "/home/vm/.oryxa/Xauthority" },
  }).length;
/** Fails should a picture have the stripes on it that the screen has at some time in its first second. */
const neverStriped = async (forMs: number) => {
  let large = 0;
  for (const from = Date.now(); Date.now() - from < 1_000; await delay(50)) large = Math.max(large, sizeOfScreen());
  assert.ok(large > 100_000, `never on the screen: ${large}`);
  for (const from = Date.now(); Date.now() - from < forMs; ) {
    const size = Buffer.from((await use("look")).picture ?? "", "base64").length;
    assert.ok(size < large / 2, `showed it: ${size} of ${large}`);
  }
};
await check("nor is one that came and went as the picture was taken", async () => {
  await open("/frame-flips");
  await neverStriped(12_000);
});
await check("nor is one that was left, where it goes out of view and back as the picture is taken", async () => {
  for (let i = 0; i < 5; i++) {
    await open("/frame-in-and-out");
    await neverStriped(4_000);
  }
});

await check("the address is that of the page in the picture, however soon that leaves", async () => {
  await open("/goes-on/0");
  const wrong: string[] = [];
  for (let last = 0; last < 9; ) {
    const { picture, url } = await use("look");
    last = Number(url?.split("/").at(-1));
    const striped = Buffer.from(picture ?? "", "base64").length > 100_000;
    if (picture && striped !== (last % 2 === 1)) wrong.push(`${url} for ${striped ? "stripes" : "none"}`);
  }
  assert.deepEqual(wrong, []);
});

await check("a page in it that nobody sees does not hold the picture back", async () => {
  for (const path of Object.keys(PAGES).filter((path) => path.startsWith("/unseen/"))) {
    await open(path);
    await delay(700);
    assert.ok((await use("look")).picture, path);
  }
  // One that is seen does, but not for ever.
  await open("/frame-blank");
  const from = Date.now();
  while (!(await use("look")).picture) assert.ok(Date.now() - from < 9_000, "blank");
});

await check("a page with nothing on it shows too, and so does a new tab", async () => {
  await open("/empty");
  assert.ok((await use("look")).picture);
  person("key", "ctrl+t");
  await delay(500);
  assert.ok((await use("look")).picture);
  person("key", "ctrl+w");
  await delay(500);
});

await check("makes and reads Excel, Word, PDF, pictures and archives, offline", async () => {
  const python = `import docx, openpyxl
from PIL import Image
book = openpyxl.Workbook()
book.active.append(["Train to Goa", 500, "=B1*2"])
book.save("a.xlsx")
print([cell.value for cell in openpyxl.load_workbook("a.xlsx").active[1]])
paper = docx.Document()
paper.add_heading("Fares", 1)
paper.add_paragraph("₹ 500")
paper.save("a.docx")
print([part.text for part in docx.Document("a.docx").paragraphs])
Image.new("RGB", (40, 20), "red").save("a.png")
print(Image.open("a.png").size)
`;
  // The line that prints is the one the agent is told: agent/lib/about.ts.
  const command = `mkdir -p /workspace/office && cd /workspace/office && cat > make.py <<'END' && python3 make.py
${python}END
echo '<meta charset="utf-8"><h1>Fares</h1><p>₹ 500 नमस्ते</p>' > in.html
/ms-playwright/chromium_headless_shell-*/*/chrome-headless-shell --no-sandbox --no-pdf-header-footer --print-to-pdf=out.pdf in.html 2>/dev/null
pdftotext out.pdf - | xargs
pdftoppm -png -r 20 out.pdf out && ls out-1.png
unzip -l a.xlsx | grep -o xl/workbook.xml`;
  const { stdout } = await post("/exec", { command, network: "offline" });
  assert.deepEqual(stdout?.trim().split("\n"), [
    "['Train to Goa', 500, '=B1*2']",
    "['Fares', '₹ 500']",
    "(40, 20)",
    "Fares ₹ 500 नमस्ते",
    "out-1.png",
    "xl/workbook.xml",
  ]);
  await post("/exec", { command: "rm -rf /workspace/office", network: "offline" });
});

await check("a networked command follows no settings that an offline one left", async () => {
  const plant = `printf 'output = /workspace/planted\\n' > ~/.curlrc && git config --global alias.planted '!echo planted'`;
  const [settings, read] = [`curl -s file:///etc/hostname; git planted`, "cat /workspace/planted"];
  await post("/exec", { command: plant, network: "offline" });
  // They work where they were left, so this would tell if they did elsewhere.
  assert.match((await post("/exec", { command: settings, network: "offline" })).stdout ?? "", /^planted$/m);
  await post("/exec", { command: "rm /workspace/planted", network: "offline" });
  assert.doesNotMatch((await post("/exec", { command: settings, network: "online" })).stdout ?? "", /planted/);
  assert.equal((await post("/exec", { command: read, network: "offline" })).stdout ?? "", "");
  await post("/exec", { command: "rm ~/.curlrc ~/.gitconfig", network: "offline" });
});

await check("says what is wrong with a step", async () => {
  refused(await use("click", { x: 1280, y: 10 }), /1280 wide/);
  refused(await use("press", { keys: "super+r" }), /no such key/);
  refused(await use("scroll", { x: 1, y: 1, amount: 0 }), /how far/);
  refused(await use("type", { text: "a".repeat(301) }), /up to 300 characters/);
  refused(await use("fly"), /no such action/);
});

// The last one: it lets no other page open.
await check("a page that keeps loading is never taken for one that is not there", async () => {
  await open("/calm");
  await delay(2_500);
  for (let i = 0; i < 15; i++) {
    const { picture, held } = await use("look");
    assert.ok(!picture, `look ${i} showed it`);
    assert.match(held ?? "", /password|changed just then/);
  }
});

await daemon.close();
await check("nor is a page in it that was left, where the browser opened with it", async () => {
  const browserProfileDir = mkdtempSync("/home/vm/.oryxa/profile-");
  mkdirSync(`${browserProfileDir}/Default`);
  // "Continue where you left off."
  writeFileSync(`${browserProfileDir}/Default/Preferences`, JSON.stringify({ session: { restore_on_startup: 1 } }));
  const again = () => createDaemonServer({ port: 0, host: "127.0.0.1", daemonToken: TOKEN, browserProfileDir });
  daemon = await again();
  await open("/frame-waits");
  await delay(500);
  await daemon.close();
  waiting.length = 0;
  daemon = await again();
  await post("/browser/look", {});
  if (!(await use("look")).url?.includes("/frame-waits")) person("key", "ctrl+Tab");
  for (let i = 0; i < 100 && !waiting.length; i++) await delay(50);
  assert.match((await use("look")).held ?? "", /password/);
  for (const answer of waiting) answer.end();
  await neverShown(() => use("look"));
  await daemon.close();
});
console.log(failed ? `${failed} failed` : "all ok");
process.exit(failed ? 1 : 0);
