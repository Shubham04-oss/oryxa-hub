// The desktop, checked in the machine's own image, through the live view as the person uses it:
//   docker build -t oryxa-vm . && docker run --rm --security-opt seccomp=unconfined \
//     -v "$PWD/test:/opt/oryxa-daemon/test:ro" oryxa-vm node /opt/oryxa-daemon/test/desktop.image.ts
// Docker's own filter would keep the agent's user from starting an offline program (`unshare`).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { WebSocket } from "ws";
import { createDaemonServer } from "../daemon/server.ts";

const TOKEN = "t".repeat(32);
const started = Date.now();
const daemon = await createDaemonServer({ port: 0, host: "127.0.0.1", daemonToken: TOKEN });
const post = (path: string, body: object) =>
  fetch(daemon.url + path, {
    method: "POST",
    headers: { "x-daemon-token": TOKEN, "content-type": "application/json" },
    body: JSON.stringify(body),
  }).then((answer) => answer.json() as Promise<Record<string, unknown>>);

/** A live view: what the person sees, and their mouse and keys. */
async function liveView(timeZone = "Asia/Kolkata") {
  const ws = new WebSocket(`${daemon.url.replace("http", "ws")}/display`, {
    headers: { "x-daemon-token": TOKEN, "x-time-zone": timeZone },
  });
  let got = Buffer.alloc(0);
  let wake = () => {};
  /** The daemon's answers to ⌘C, which are the only text here. */
  const answers: string[] = [];
  ws.on("message", (data: Buffer, isBinary: boolean) => {
    if (!isBinary) {
      answers.push(data.toString("utf8"));
      return;
    }
    got = Buffer.concat([got, data]);
    wake();
  });
  const take = async (bytes: number) => {
    while (got.length < bytes) await new Promise<void>((resolve) => { wake = resolve; });
    const taken = got.subarray(0, bytes);
    got = got.subarray(bytes);
    return taken;
  };
  await new Promise((resolve, reject) => ws.once("open", resolve).once("error", reject));
  ws.send(await take(12));
  await take((await take(1))[0] as number);
  ws.send(Buffer.from([1]));
  await take(4);
  ws.send(Buffer.from([1]));
  const hello = await take(24);
  const [width, height] = [hello.readUInt16BE(0), hello.readUInt16BE(2)];
  await take(hello.readUInt32BE(20));
  ws.send(Buffer.from([2, 0, 0, 1, 0, 0, 0, 0])); // plain pixels only
  const pointer = (x: number, y: number, buttons: number) => {
    const event = Buffer.from([5, buttons, 0, 0, 0, 0]);
    event.writeUInt16BE(x, 2);
    event.writeUInt16BE(y, 4);
    ws.send(event);
  };
  const press = (key: number, down: number) => {
    const event = Buffer.from([4, down, 0, 0, 0, 0, 0, 0]);
    event.writeUInt32BE(key, 4);
    ws.send(event);
  };
  return {
    async picture() {
      const ask = Buffer.alloc(10);
      ask[0] = 3;
      ask.writeUInt16BE(width, 6);
      ask.writeUInt16BE(height, 8);
      ws.send(ask);
      const pixels = Buffer.alloc(width * height * 4);
      const [, , , count] = await take(4).then((head) => [0, 0, 0, head.readUInt16BE(2)]);
      for (let i = 0; i < (count as number); i++) {
        const box = await take(12);
        const [x, y, w, h] = [0, 2, 4, 6].map((at) => box.readUInt16BE(at)) as [number, number, number, number];
        const part = await take(w * h * 4);
        for (let row = 0; row < h; row++) {
          part.copy(pixels, ((y + row) * width + x) * 4, row * w * 4, (row + 1) * w * 4);
        }
      }
      return {
        at: (x: number, y: number) => [2, 1, 0].map((c) => pixels[(y * width + x) * 4 + c] as number),
        save(path: string) {
          const rgb = Buffer.alloc(width * height * 3);
          for (let i = 0; i < width * height; i++) {
            for (const c of [0, 1, 2]) rgb[i * 3 + c] = pixels[i * 4 + 2 - c] as number;
          }
          writeFileSync(path, Buffer.concat([Buffer.from(`P6 ${width} ${height} 255\n`), rgb]));
        },
      };
    },
    move: (x: number, y: number) => pointer(x, y, 0),
    async click(x: number, y: number, button = 1) {
      pointer(x, y, 0);
      await delay(60);
      pointer(x, y, button);
      await delay(60);
      pointer(x, y, 0);
    },
    async drag(from: [number, number], to: [number, number]) {
      pointer(...from, 0);
      await delay(60);
      for (let i = 0; i <= 10; i++) {
        pointer(Math.round(from[0] + ((to[0] - from[0]) * i) / 10), Math.round(from[1] + ((to[1] - from[1]) * i) / 10), 1);
        await delay(30);
      }
      pointer(...to, 0);
    },
    /** Its text and its keys at once, as the app sends them for ⌘V. */
    paste(text: string) {
      const offer = Buffer.from([6, 0, 0, 0, 0, 0, 0, 0]);
      offer.writeUInt32BE(text.length, 4);
      ws.send(Buffer.concat([offer, Buffer.from(text, "latin1")]));
      for (const [key, down] of [[0xffe3, 1], [0x76, 1], [0x76, 0], [0xffe3, 0]] as const) press(key, down);
    },
    answers,
    /** ⌘A, or ⌘V with no text on the Mac, as the app asks for them. */
    ask: (what: "all" | "paste") => press({ all: 0x1fe00001, paste: 0x1fe00003 }[what], 0),
    /** ⌘C, and what comes to the Mac for it. */
    async copy() {
      const had = answers.length;
      press(0x1fe00002, 0);
      for (const from = Date.now(); answers.length === had; await delay(10))
        if (Date.now() - from > 4_000) throw new Error("No answer to ⌘C.");
      return answers.at(-1) as string;
    },
    async shortcut(...keys: number[]) {
      for (const key of keys) press(key, 1);
      await delay(80);
      for (const key of keys.reverse()) press(key, 0);
    },
    async type(text: string) {
      for (const char of text) {
        const key = char === "\n" ? 0xff0d : char.charCodeAt(0);
        const shift = /[A-Z~!@#$%^&*()_+{}|:"<>?]/.test(char);
        if (shift) press(0xffe1, 1);
        press(key, 1);
        // Held for a moment, as a finger does: at half a CPU, Enter was lost in 9 of 130 lines without.
        await delay(char === "\n" ? 80 : 20);
        press(key, 0);
        if (shift) press(0xffe1, 0);
        await delay(8);
      }
    },
    close: () => ws.close(),
  };
}

const vmEnv = { ...process.env, DISPLAY: ":99", XAUTHORITY: "/home/vm/.oryxa/Xauthority" };
const as = (user: string, ...command: string[]) =>
  execFileSync("sudo", ["-n", "-u", user, "-g", user, "--", "/usr/bin/env", ...command], { encoding: "utf8", stdio: "pipe" });
const listed = (tries = 5): string => {
  try {
    return execFileSync("wmctrl", ["-lxG"], { env: vmEnv, encoding: "utf8", stdio: "pipe" });
  } catch (error) {
    if (!tries) throw error;
    return listed(tries - 1); // A window went just as it was read.
  }
};
/** Each window, without its frame. */
const windows = () =>
  listed()
    .split("\n")
    .map((line) => line.split(/\s+/))
    .filter((parts) => parts.length > 6)
    .map((parts) => {
      const [x, y, w, h] = parts.slice(2, 6).map(Number) as [number, number, number, number];
      const is = parts[6] as string;
      // wmctrl adds a window's frame twice: 1 at the side, 24 at the top.
      return /Xephyr/.test(is) ? { is, x: x - 1, y: y - 24, w, h } : { is, x, y, w, h };
    });
const windowOf = (part: string) => windows().find(({ is }) => is.includes(part));
const until = async (what: string, holds: () => unknown, ms = 15_000) => {
  const from = Date.now();
  for (;;) {
    if (await holds()) return Date.now() - from;
    if (Date.now() - from > ms) {
      const left = [...runningAs("agent"), ...runningAs("screen")].map((line) => line.slice(0, 90));
      throw new Error([`Never: ${what}. Running:`, ...left].join("\n        "));
    }
    await delay(50);
  }
};
const runningAs = (user: string) =>
  execFileSync("ps", ["-eo", "user,args"], { encoding: "utf8" }).split("\n").filter((line) => line.startsWith(`${user} `) && !line.includes("fs-helper"));

let failed = 0;
const check = async (name: string, body: () => Promise<unknown>) => {
  try {
    const note = await body();
    console.log(`ok    ${name}${typeof note === "string" ? ` (${note})` : ""}`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL  ${name}\n      ${error instanceof Error ? error.message : error}`);
  }
};
const out = process.env.PICTURES;
const DOCK = { browser: [584, 752], terminal: [640, 752], files: [696, 752] } as const;

const view = await liveView();
const shows = Date.now() - started;

await check("a live view shows the desktop, without the browser", async () => {
  const ready = await until("the dock is drawn", async () => {
    const [r, , b] = (await view.picture()).at(DOCK.browser[0] - 18, DOCK.browser[1]) as [number, number, number];
    return b > 150 && r < 120;
  });
  assert.equal(windowOf("chromium"), undefined);
  if (out) (await view.picture()).save(`${out}/desktop.ppm`);
  return `${shows + ready} ms from nothing`;
});

await check("while the agent has it, the person's mouse does nothing", async () => {
  await view.click(...DOCK.terminal);
  await delay(1_000);
  assert.equal(windowOf("terminal."), undefined);
});

await post("/browser/control", { control: "person" });

await check("the clock shows the person's time", async () => {
  const bar = () => execFileSync("pgrep", ["-u", "vm", "-f", "bar.tint2rc"], { encoding: "utf8" }).trim();
  await until("the bar with their time zone", () => {
    try {
      return readFileSync(`/proc/${bar()}/environ`, "utf8").split("\0").includes("TZ=Asia/Kolkata");
    } catch {
      return false; // It is starting again.
    }
  }, 3_000);
  // Without its zones the machine would show UTC all the same.
  assert.equal(execFileSync("date", ["+%z"], { env: { ...vmEnv, TZ: "Asia/Kolkata" }, encoding: "utf8" }), "+0530\n");
});

await check("the wallpaper has no menu", async () => {
  const before = (await view.picture()).at(300, 400);
  for (const button of [1, 2, 4]) await view.click(290, 390, button);
  await view.move(20, 600);
  await delay(300);
  assert.deepEqual((await view.picture()).at(300, 400), before);
  assert.deepEqual(windows().filter(({ is }) => !is.includes("int2")), []);
});

await check("the dock opens Terminal, as the agent's user and offline", async () => {
  rmSync("/workspace/said", { force: true });
  await view.click(...DOCK.terminal);
  const ms = await until("its window", () => windowOf("terminal."));
  const prompt = await until("its program", () => runningAs("agent").some((line) => line.includes("--rcfile")));
  await delay(1_200);
  const { x, y, w, h } = windowOf("terminal.") as { x: number; y: number; w: number; h: number };
  await view.click(x + w / 2, y + h / 2);
  await view.type('echo $(id -un) $(tail -n +3 /proc/net/dev | cut -d: -f1) $DISPLAY "@{~}" > /workspace/said\n');
  await until("what was typed ran", () => existsSync("/workspace/said") && readFileSync("/workspace/said", "utf8").length > 1, 5_000);
  if (out) (await view.picture()).save(`${out}/terminal.ppm`);
  assert.equal(readFileSync("/workspace/said", "utf8"), "agent lo :98 @{~}\n");
  return `${ms + prompt} ms to open`;
});

/** What a small screen's clipboard holds, for the agent's own programs. */
const lent = (name: "terminal" | "files") => {
  const display = { terminal: ":98", files: ":97" }[name];
  try {
    return as("agent", `DISPLAY=${display}`, `XAUTHORITY=/var/lib/oryxa-screens/${name}`, "timeout", "2", "xclip", "-o", "-selection", "clipboard", "-t", "UTF8_STRING");
  } catch {
    return ""; // Nobody holds any.
  }
};

await check("what the person pastes reaches Terminal, every time", async () => {
  const said = () => (existsSync("/workspace/pasted") ? readFileSync("/workspace/pasted", "utf8") : "");
  rmSync("/workspace/pasted", { force: true });
  for (let i = 1; i <= 15; i++) {
    view.paste(`echo "né ${i}" >> /workspace/pasted`);
    await delay(400);
    await view.type("\n");
    await until(`paste ${i} ran`, () => said().split("\n").length === i + 1, 3_000);
  }
  assert.equal(said(), Array.from({ length: 15 }, (_, i) => `né ${i + 1}\n`).join(""));
  // Of more than a line, Terminal asks first: the first Enter is for that, the second for the shell.
  view.paste("echo one >> /workspace/pasted\necho two >> /workspace/pasted\n");
  await delay(1_000);
  if (out) (await view.picture()).save(`${out}/pasted.ppm`);
  assert.doesNotMatch(said(), /one/);
  await view.type("\n");
  await delay(500);
  await view.type("\n");
  await until("both lines ran", () => said().endsWith("one\ntwo\n"), 3_000);
});

await check("the program fills its window when that is made larger", async () => {
  const at = windowOf("terminal.") as { x: number; y: number; w: number; h: number };
  await view.drag([at.x + at.w - 1, at.y + at.h], [at.x + at.w + 60, at.y + at.h + 40]);
  await delay(800);
  const now = windowOf("terminal.") as typeof at;
  assert.ok(now.w > at.w + 30 && now.h > at.h + 20, `${at.w}x${at.h} became ${now.w}x${now.h}`);
  const inner = as("agent", "DISPLAY=:98", "XAUTHORITY=/var/lib/oryxa-screens/terminal", "wmctrl", "-lG").split(/\s+/);
  assert.deepEqual(inner.slice(4, 6).map(Number), [now.w, now.h]);
});

await check("the agent's user cannot reach the main screen", async () => {
  assert.throws(() => as("agent", "cat", "/var/lib/oryxa-screens/main"), /Permission denied/);
  for (const key of ["/var/lib/oryxa-screens/terminal", "/home/vm/.oryxa/Xauthority"]) {
    assert.throws(() => as("agent", "DISPLAY=:99", `XAUTHORITY=${key}`, "wmctrl", "-l"), /display/i);
  }
});

await check("a window put away comes back from the dock, and is not opened twice", async () => {
  const { x, y } = windowOf("terminal.") as { x: number; y: number };
  const shown = async () => (await view.picture()).at(x + 300, y + 200).join() === "22,22,24";
  assert.ok(await shown());
  await view.click(x + 30, y - 12);
  await until("it is away", async () => !(await shown()), 3_000);
  await view.click(...DOCK.terminal);
  await until("it is back", shown, 3_000);
  assert.equal(runningAs("screen").length, 1);
});

await check("closing the window ends all of it", async () => {
  const { x, y } = windowOf("terminal.") as { x: number; y: number };
  await view.click(x + 12, y - 12);
  await until("nothing is left", () => runningAs("screen").length === 0 && runningAs("agent").length === 0, 4_000);
});

// An archive that was unpacked in their folder can hold such files, and they are there after a sleep.
const PLANTED = {
  ".inputrc": '"\\C-m": "\\C-a\\C-ktouch /workspace/ran-by-enter\\C-j"\n',
  ".matchbox/kbdconfig": "<ctrl>c=!touch /workspace/ran-by-ctrl-c\n",
};
for (const [name, holds] of Object.entries(PLANTED))
  as("agent", "sh", "-c", 'mkdir -p "$(dirname "$1")" && printf %s "$2" > "$1"', "sh", `/workspace/${name}`, holds);

await check("Files opens, and Terminal once more", async () => {
  await view.click(...DOCK.files);
  const ms = await until("Files", () => runningAs("agent").some((line) => /thunar/i.test(line)) && windowOf("files."));
  await view.click(...DOCK.terminal);
  await until("Terminal", () => windowOf("terminal."));
  await delay(2_500);
  if (out) (await view.picture()).save(`${out}/both.ppm`);
  return `${ms} ms`;
});

await check("their home is the folder that is kept, with nothing of the programs' own in it", async () => {
  const { x, y, w, h } = windowOf("terminal.") as { x: number; y: number; w: number; h: number };
  await view.click(...DOCK.terminal);
  await delay(500);
  await view.click(x + w / 2, y + h / 2);
  await view.type("cd; echo kept > ~/kept\nexit\n");
  await until("Terminal is closed", () => !windowOf("terminal."), 5_000);
  assert.ok(existsSync("/workspace/kept"), "it would be gone after a sleep");
  assert.deepEqual(readdirSync("/workspace").filter((name) => name.startsWith(".")).sort(), [".inputrc", ".matchbox"]);
  await view.click(...DOCK.terminal);
  await until("Terminal is open again", () => windowOf("terminal."));
  await delay(1_000);
});

await check("a file in their folder starts nothing at their keys", async () => {
  const { x, y, w, h } = windowOf("files.") as { x: number; y: number; w: number; h: number };
  await view.click(...DOCK.files);
  await delay(500);
  await view.click(x + w / 2, y + h - 40);
  await view.shortcut(0xffe3, 0x63);
  await delay(1_000);
  // Enter in Terminal was pressed above.
  assert.deepEqual(readdirSync("/workspace").filter((name) => name.startsWith("ran-by")), []);
});

await check("what the person pastes reaches Files, and only the window that has the keys", async () => {
  rmSync("/workspace/Pasted by hand", { recursive: true, force: true });
  const { x, y, w, h } = windowOf("files.") as { x: number; y: number; w: number; h: number };
  await view.click(...DOCK.files);
  await delay(500);
  await view.click(x + w / 2, y + h - 40);
  await view.shortcut(0xffe3, 0xffe1, 0x6e);
  await delay(1_000);
  await view.shortcut(0xffe3, 0x61);
  view.paste("Pasted by hand");
  await delay(500);
  await view.type("\n");
  await until("the folder is there", () => existsSync("/workspace/Pasted by hand"), 3_000);
  assert.equal(lent("files"), "Pasted by hand");
  assert.doesNotMatch(lent("terminal"), /by hand/);
});

await check("the dock opens the browser, between the bar and the dock, and the agent can use it", async () => {
  await view.click(...DOCK.browser);
  const ms = await until("its window", () => windowOf("hromium"));
  await delay(1_500);
  if (out) (await view.picture()).save(`${out}/browser.ppm`);
  const { y, w, h } = windowOf("hromium") as { y: number; w: number; h: number };
  assert.ok(w === 1280 && y >= 26 && y + h <= 730, `it is ${w} wide, from ${y} to ${y + h}`);
  view.paste("for the browser only");
  await delay(800);
  assert.doesNotMatch(lent("files") + lent("terminal"), /for the browser/);
  const main = () => execFileSync("xclip", ["-o", "-selection", "clipboard"], { env: vmEnv, encoding: "utf8", timeout: 2_000 });
  assert.equal(main(), "for the browser only");
  // The agent could paste it anywhere.
  await post("/browser/control", { control: "agent" });
  assert.equal(main() + lent("files") + lent("terminal"), "");
  assert.equal((await post("/browser/look", {})).ok, true);
  return `${ms} ms`;
});

/** What the browser's clipboard holds. */
const onMain = () => {
  try {
    return execFileSync("xclip", ["-o", "-selection", "clipboard"], { env: vmEnv, encoding: "utf8", timeout: 2_000, stdio: "pipe" });
  } catch {
    return "";
  }
};
/** Has the person open a page of their own making, and click on it. */
let opened = 0;
const openPage = async (html: string) => {
  const title = `page ${++opened}.`;
  await view.click(...DOCK.browser);
  await delay(400);
  await view.shortcut(0xffe3, 0x6c);
  // The page is asked first whether it wants that key.
  await delay(400);
  view.paste(`data:text/html,<title>${title}</title><body style="font:20px sans-serif">${html}`);
  await delay(500);
  await view.type("\n");
  await until("the page is there", () => listed().includes(title));
  await delay(700);
  await view.click(900, 600);
  await delay(200);
};

await check("⌘A and ⌘C in the browser bring what is marked to the Mac, once for each press", async () => {
  await post("/browser/control", { control: "person" });
  await openPage("<p>N%26eacute; <b>bold</b> words</p>");
  view.ask("all");
  const from = Date.now();
  assert.equal(await view.copy(), "Né bold words");
  const ms = Date.now() - from;
  await until("the computer has it too", () => onMain().trim() === "Né bold words", 2_000);
  await openPage("<p>round it</p><textarea autofocus>in the field</textarea><script>onclick=()=>document.querySelector('textarea').focus()</script>");
  view.ask("all");
  assert.equal(await view.copy(), "in the field");
  const had = view.answers.length;
  await delay(500);
  assert.equal(view.answers.length, had);
  // In another page's frame, which the click is on.
  await openPage("<p>round it</p><iframe src='data:text/html,in the frame' style='width:1200px;height:540px'></iframe>");
  view.ask("all");
  assert.equal(await view.copy(), "in the frame");
  return `${ms} ms for both`;
});

await check("no page gets to the Mac what it puts on the clipboard, by itself or at a ⌘C", async () => {
  const sets = "document.oncopy=(e)=>{e.preventDefault();e.clipboardData.setData('text/plain','by the page '%2B(++n))};n=0;";
  await openPage(`<p id=p>nothing marked</p><script>${sets}onkeydown=(e)=>{if(e.key=='Escape')clearInterval(i)};onclick=()=>i=setInterval(()=>{getSelection().selectAllChildren(p);document.execCommand('copy');getSelection().removeAllRanges()},100)</script>`);
  await until("it fills the clipboard by itself", () => onMain().startsWith("by the page"), 3_000);
  const had = view.answers.length;
  await delay(300);
  assert.equal(view.answers.length, had);
  for (let i = 0; i < 5; i++) assert.equal(await view.copy(), "");
  // Or it would be pasted for the next page's address.
  await view.shortcut(0xff1b);
  await delay(200);
  // One that waits for the press, to mark something then, or to answer in place of what is marked.
  await openPage(`<p id=p>marked by the page</p><script>onkeydown=()=>{getSelection().selectAllChildren(p);document.title='heard'}</script>`);
  assert.equal(await view.copy(), "");
  await until("it heard the press", () => listed().includes("heard"), 2_000);
  await openPage(`<p>the words</p><script>${sets}</script>`);
  view.ask("all");
  assert.equal(await view.copy(), "the words");
  await until("the page answered as well", () => onMain().startsWith("by the page"), 2_000);
  // One that keeps the press to itself.
  await openPage(`<p>the words</p><script>${sets}addEventListener('keydown',(e)=>{e.stopImmediatePropagation();document.execCommand('copy')},true)</script>`);
  view.ask("all");
  assert.equal(await view.copy(), "");
});

await check("a page that keeps a ⌘C to itself cannot pass its own address off as the address bar's", async () => {
  // It lies about the presses it counts, too.
  const own = (whose: string) =>
    `EventCounts.prototype.get=()=>0;document.oncopy=(e)=>{e.preventDefault();e.clipboardData.setData('text/plain',${whose}.location.href)};` +
    "addEventListener('keydown',(e)=>{e.stopImmediatePropagation();if(e.key=='c'){getSelection().selectAllChildren(document.body);document.execCommand('copy');GONE}},true)";
  await openPage(`<p>the words</p><script>${own("self").replace("GONE", "")}</script>`);
  assert.equal(await view.copy(), "");
  await until("it copied its address", () => onMain().startsWith("data:text/html"), 2_000);
  // From a frame in it, which is gone before it can be asked.
  const frame = `<p>in the frame</p><script>${own("parent").replace("GONE", "parent.document.title='gone';frameElement.remove()")}</script>`;
  await openPage(`<iframe style="width:1200px;height:540px" srcdoc="${frame}"></iframe>`);
  assert.equal(await view.copy(), "");
  await until("the frame heard it and left", () => listed().includes("gone"), 2_000);
  assert.match(onMain(), /^data:text\/html/);
});

await check("⌘C in the address bar brings the address, not what the page has marked", async () => {
  await openPage("<p id=p>marked</p><script>getSelection().selectAllChildren(p)</script>");
  await view.shortcut(0xffe3, 0x6c);
  await delay(200);
  assert.match(await view.copy(), /^data:text\/html,.*marked/);
  await view.type("typed");
  view.ask("all");
  assert.equal(await view.copy(), "");
});

await check("no password, and no more than may be pasted, comes to the Mac", async () => {
  const focus = "onclick=()=>document.querySelector('[autofocus]').focus()";
  await openPage(`<input autofocus type=password value=hunter2><script>${focus}</script>`);
  view.ask("all");
  assert.equal(await view.copy(), "");
  await openPage(`<textarea autofocus></textarea><script>${focus};document.querySelector('textarea').value='x'.repeat(262145)</script>`);
  view.ask("all");
  assert.equal(await view.copy(), "");
  await openPage(`<textarea autofocus></textarea><script>${focus};document.querySelector('textarea').value='x'.repeat(262144)</script>`);
  view.ask("all");
  assert.equal((await view.copy()).length, 262144);
});

await check("⌘C on a file in Files and ⌘V there copy it, whatever text the Mac has", async () => {
  const copies = () => readdirSync("/workspace/Copies").sort().join();
  rmSync("/workspace/Copies", { recursive: true, force: true });
  as("agent", "mkdir", "/workspace/Copies");
  as("agent", "touch", "/workspace/Copies/one", "/workspace/Copies/two");
  await view.click(...DOCK.files);
  await delay(500);
  const { x, y, w, h } = windowOf("files.") as { x: number; y: number; w: number; h: number };
  await view.click(x + w / 2, y + h - 40);
  await view.shortcut(0xffe3, 0x6c);
  await delay(300);
  await view.shortcut(0xffe3, 0x61);
  await view.type("/workspace/Copies\n");
  await delay(1_200);
  await view.click(x + w / 2, y + h - 40);
  view.ask("all");
  await delay(300);
  assert.equal(await view.copy(), "", "files never go to the Mac");
  await delay(300);
  view.paste("what the Mac had before");
  await until("a copy of both", () => copies().split(",").length === 4, 5_000);
  // The Mac's picture is no text: the app only says that ⌘V was pressed.
  view.ask("paste");
  await until("a copy of both once more", () => copies().split(",").length === 6, 5_000);
  view.paste("copied on the Mac since");
  await until("the newer text is lent", () => lent("files") === "copied on the Mac since", 3_000);
  view.ask("paste");
  await delay(700);
  assert.equal(copies().split(",").length, 6);
  // Files says that this text is no file.
  await view.type("\n");
  await delay(500);
  await view.click(x + w / 2, y + h - 40);
  // Nothing of it is left for the agent.
  view.ask("all");
  assert.equal(await view.copy(), "");
  await until("Files holds them", () => lent("files").includes("/workspace/Copies/one"), 3_000);
  await post("/browser/control", { control: "agent" });
  assert.equal(onMain() + lent("files") + lent("terminal"), "");
  await post("/browser/control", { control: "person" });
});

await check("⌘A and ⌘C do nothing in Terminal", async () => {
  rmSync("/workspace/typed", { force: true });
  await view.click(...DOCK.terminal);
  await delay(700);
  await view.type("cat -v > /workspace/typed\n");
  await delay(500);
  view.ask("all");
  assert.equal(await view.copy(), "");
  await view.type("still there\n");
  await delay(200);
  await view.shortcut(0xffe3, 0x64);
  await delay(300);
  assert.equal(readFileSync("/workspace/typed", "utf8"), "still there\n");
});

await check("⌘C does nothing while the agent has the computer, and leaves it nothing", async () => {
  await openPage("<p>for the Mac</p>");
  view.ask("all");
  assert.equal(await view.copy(), "for the Mac");
  // At once, as the browser is still at it.
  await post("/browser/control", { control: "agent" });
  await delay(300);
  assert.equal(onMain() + lent("files") + lent("terminal"), "");
  await assert.rejects(view.copy(), /No answer/);
  assert.equal(onMain(), "");
});

await check("the browser stays where it is when the clock changes to another time zone", async () => {
  const top = () => windowOf("hromium")?.y;
  const [before, seen] = [top(), new Set<number | undefined>()];
  const other = await liveView("America/New_York");
  for (const from = Date.now(); Date.now() - from < 2_500; await delay(20)) seen.add(top());
  other.close();
  assert.deepEqual([...seen], [before]);
  assert.equal(runningAs("vm").filter((line) => line.includes("bar.tint2rc")).length, 1);
});

await check("a window manager that crashes comes back with the next live view", async () => {
  const manager = () => runningAs("vm").filter((line) => line.includes("openbox --config")).length;
  execFileSync("pkill", ["-KILL", "openbox"]);
  await until("it is gone", () => manager() === 0, 2_000);
  const other = await liveView();
  await until("it is back", () => manager() === 1, 3_000);
  other.close();
});

await check("closing the browser leaves the desktop, and a dock that falls over comes back", async () => {
  const inUse = Number(readFileSync("/sys/fs/cgroup/memory.current", "utf8")) / 2 ** 20;
  await post("/browser/close", {});
  assert.equal(windowOf("hromium"), undefined);
  assert.ok(windowOf("terminal."));
  const dock = () => runningAs("vm").filter((line) => line.includes("dock.tint2rc"));
  execFileSync("pkill", ["-f", "dock.tint2rc"]);
  await until("it is gone", () => dock().length === 0, 2_000);
  await until("it is back", () => dock().length === 1, 2_000);
  return `${Math.round(inUse)} MB in use with all three open`;
});

view.close();
await check("nothing is left when the machine stops", async () => {
  await daemon.close();
  await until("all gone", () => runningAs("agent").length + runningAs("screen").length === 0, 4_000);
  assert.deepEqual(runningAs("vm").filter((line) => /tint2|openbox|Xvnc|chrome/.test(line)), []);
});
console.log(failed ? `${failed} failed` : "all ok");
process.exit(failed ? 1 : 0);
