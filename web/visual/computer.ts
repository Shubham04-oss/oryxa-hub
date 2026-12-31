// The cloud computer's screen: the little of VNC (RFC 6143) that noVNC asks for, with one still picture.
import { readFileSync } from "node:fs";
import type { Browser, Context } from "playwright";
import { PNG } from "pngjs";

const [WIDTH, HEIGHT] = [1320, 792];

/** The picture as noVNC takes it: a byte each of red, green and blue, and one of nothing. */
async function pixels(browser: Browser): Promise<Buffer> {
  const context = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT } });
  try {
    const page = await context.newPage();
    const svg = readFileSync(new URL("computer.svg", import.meta.url), "utf8");
    await page.setContent(`<body style="margin:0">${svg}`);
    return PNG.sync.read(await page.screenshot()).data;
  } finally {
    await context.close();
  }
}

const u16 = (...all: number[]) => Buffer.from(Uint16Array.from(all).buffer).swap16();
const u32 = (n: number) => u16(n >>> 16, n & 0xffff);

let screen: Promise<Buffer> | undefined;

/** Answers every WebSocket to the live view. */
export async function serveComputer(browser: Browser, context: Context) {
  await context.routeWebSocket(/\/live\//, (socket) => {
    const hello = Buffer.from("RFB 003.008\n");
    let step = 0;
    let isDrawn = false;
    socket.onMessage((message) => {
      const kind = Buffer.from(message)[0];
      step += 1;
      // It takes the version, picks "no password", and then shares the screen.
      if (step === 1) return socket.send(Buffer.from([1, 1]));
      if (step === 2) return socket.send(u32(0));
      if (step === 3) {
        const colours = Buffer.from([32, 24, 0, 1, 0, 255, 0, 255, 0, 255, 0, 8, 16, 0, 0, 0]);
        const name = Buffer.from("cloud");
        const size = u16(WIDTH, HEIGHT);
        return socket.send(Buffer.concat([size, colours, u32(name.length), name]));
      }
      // It asks for the screen again and again; nothing on it changes.
      if (kind !== 3 || isDrawn) return;
      isDrawn = true;
      screen ??= pixels(browser);
      void screen.then((data) => {
        const head = Buffer.concat([u16(0, 1), u16(0, 0, WIDTH, HEIGHT), u32(0)]);
        socket.send(Buffer.concat([head, data]));
      });
    });
    socket.send(hello);
  });
  // noVNC looks for what a socket can do on its class itself, and Playwright's has it one class up.
  await context.addInitScript(() => {
    const own = WebSocket.prototype;
    const above = Object.getOwnPropertyDescriptors(Object.getPrototypeOf(own));
    for (const [name, what] of Object.entries(above))
      if (!Object.hasOwn(own, name)) Object.defineProperty(own, name, what);
  }, null);
}
