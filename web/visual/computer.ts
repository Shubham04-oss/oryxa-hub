// The cloud computer's screen: the little of VNC (RFC 6143) that noVNC asks for, with one still picture.
import { readFileSync } from "node:fs";
import type { Browser, Context } from "playwright";
import { PNG } from "pngjs";
import type { Look } from "./screens.ts";

export type Size = readonly [width: number, height: number];

/** Its size by itself, in the drawing's own shape. */
const USUAL: Size = [1320, 792];
/** Beside the drawn screen the landscape has no sky: the card that it lies on shows. */
const CARD: Record<Look, string> = { dark: "#27272b", light: "#ffffff" };

/** The picture as noVNC takes it: a byte each of red, green and blue, and one of nothing. */
async function pixels(browser: Browser, [width, height]: Size, look: Look): Promise<Buffer> {
  const context = await browser.newContext({ viewport: { width, height } });
  try {
    const page = await context.newPage();
    const svg = readFileSync(new URL("computer.svg", import.meta.url), "utf8");
    // A wider screen has more of the landscape beside the windows, as the drawn small ones do.
    await page.setContent(
      `<style>body { margin: 0; background: ${CARD[look]} } svg { display: block; width: 100vw; height: 100vh; overflow: visible }</style>${svg}`,
    );
    return PNG.sync.read(await page.screenshot()).data;
  } finally {
    await context.close();
  }
}

const u16 = (...all: number[]) => Buffer.from(Uint16Array.from(all).buffer).swap16();
const u32 = (n: number) => u16(n >>> 16, n & 0xffff);

const screens = new Map<string, Promise<Buffer>>();

/** Answers every WebSocket to the live view. */
export async function serveComputer(
  browser: Browser,
  context: Context,
  look: Look,
  size: Size = USUAL,
) {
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
        return socket.send(Buffer.concat([u16(...size), colours, u32(name.length), name]));
      }
      // It asks for the screen again and again; nothing on it changes.
      if (kind !== 3 || isDrawn) return;
      isDrawn = true;
      const key = `${size} ${look}`;
      const screen = screens.get(key) ?? pixels(browser, size, look);
      screens.set(key, screen);
      void screen.then((data) => {
        const head = Buffer.concat([u16(0, 1), u16(0, 0, ...size), u32(0)]);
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
