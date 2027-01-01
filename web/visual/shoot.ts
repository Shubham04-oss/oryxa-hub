// Draws the web app as the drawings show it, against a stand-in hub, and says how far it is from them:
// node web/visual/shoot.ts Home MainTalk --look dark. README.md has the rest.
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs, stripVTControlCharacters } from "node:util";
import react from "@vitejs/plugin-react";
import type { Browser, Context, Page, Route } from "playwright";
import { createServer, preview } from "vite";
import { covered, faults, kept } from "./check.ts";
import { type Box, compare, cut } from "./compare.ts";
import { serveComputer } from "./computer.ts";
import { type Given, hideFocus, prepare, styles } from "./page.ts";
import { serveRooms } from "./rooms.ts";
import { type Look, looksIn, SCREENS, type Screen } from "./screens.ts";
import { answer, linesOf, RIYA, type World, world } from "./world.ts";

const WEB = dirname(import.meta.dirname);
const PICTURES = join(WEB, "../docs/redesign/pictures");
/** One browser draws this many pages at a time. */
const AT_ONCE = 4;
/** A step that finds nothing by then is not there, also on a computer that others use. */
const STEP_MS = 20_000;
/** The first page of a run has Vite read all of the app, on a computer that others may be using. */
const LOAD_MS = 60_000;

const { values: given, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    all: { type: "boolean" },
    look: { type: "string", default: "both" },
    size: { type: "string" },
    out: { type: "string", default: join(tmpdir(), "oryxa-visual") },
    ref: { type: "string", default: process.env.VISUAL_REF },
    built: { type: "boolean" },
    list: { type: "boolean" },
    press: { type: "boolean" },
    walk: { type: "boolean" },
  },
});

/** Playwright as it is installed on this computer: in this project, for all, or behind its command. */
async function playwright(): Promise<typeof import("playwright")> {
  const ways = [() => createRequire(import.meta.url).resolve("playwright")];
  for (const folder of (process.env.PATH ?? "").split(delimiter))
    ways.push(() => join(dirname(realpathSync(join(folder, "playwright"))), "index.js"));
  for (const way of ways)
    try {
      const found = await import(pathToFileURL(way()).href);
      return found.default ?? found;
    } catch {}
  console.error("Playwright is not here. web/visual/README.md says how to install it.");
  process.exit(1);
}

// ---- What to draw

/** As drawn, two beside each other, one column, and the chat alone: each of `Size` in src/room.ts. */
const SIZES = "1280x820,1000x700,760x700,390x640";
type Shot = { name: string; look: Look; screen: Screen; size: [number, number]; compares: boolean };

function shots(): Shot[] {
  const checks = given.press || given.walk;
  // Where things stand is the same in both looks.
  const looks = looksIn(checks && given.look === "both" ? "light" : given.look);
  // A sheet of parts is no page that anybody presses or writes on.
  const isPage = (name: string) => !SCREENS[name].path.startsWith("/visual/");
  const names = given.all
    ? Object.keys(SCREENS).filter((n) => !SCREENS[n].board && (!checks || isPage(n)))
    : positionals;
  const sizes = (given.size ?? (given.press ? SIZES : undefined))?.split(",").map((one) => {
    const size = one.split("x").map(Number) as [number, number];
    if (size.length !== 2 || !size.every((n) => n > 0)) throw new Error(`--size ${one} is no WxH`);
    return size;
  });
  return names.flatMap((name) => {
    // A name as the drawing's picture has it, HomeDark, is that look alone.
    const [, bare = name, own] = /^(\w+?)(Dark|Light)$/.exec(name) ?? [];
    const screen = SCREENS[bare];
    if (!screen) throw new Error(`No screen is called ${name}. --list has them all.`);
    if (screen.board) {
      console.log(`${bare}: not drawn here, it is ${screen.board}`);
      return [];
    }
    const mine = own ? looksIn(own.toLowerCase()) : looks;
    const drawn: [number, number] = screen.size ?? [1280, 820];
    return mine.flatMap((look) =>
      (sizes ?? [drawn]).map((size) => ({ name: bare, look, screen, size, compares: !sizes })),
    );
  });
}

const upper = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);
const dataUrl = (path: string, type: string) =>
  `data:image/${type};base64,${readFileSync(path).toString("base64")}`;

/** The drawn picture of a screen: the exact one, or that of the repository. */
async function drawnOf(browser: Browser, { name, look, size, screen }: Shot) {
  const [width, height] = size;
  const exact = given.ref && join(given.ref, `${name}${upper(look)}.png`);
  if (exact) {
    if (!existsSync(exact)) return undefined;
    const { x, y } = screen.from ?? { x: 0, y: 0 };
    return cut(readFileSync(exact), { x, y, width, height });
  }
  const kebab = name.replace(/(?<=[a-z])[A-Z]/g, "-$&").toLowerCase();
  const path = join(PICTURES, `${kebab}-${look}.webp`);
  if (!existsSync(path)) return undefined;
  // The window lies in the middle of its desk.
  const desk = { width: 1408, height: 936 };
  const { x, y } = screen.from ?? { x: (desk.width - width) / 2, y: (desk.height - height) / 2 };
  const context = await browser.newContext({ viewport: desk });
  try {
    const page = await context.newPage();
    await page.setContent(
      `<body style="margin:0"><img style="display:block" src="${dataUrl(path, "webp")}">`,
    );
    return cut(await page.screenshot(), { x, y, width, height });
  } finally {
    await context.close();
  }
}

// ---- The stand-in hub, in front of the page's requests

const STREAM = { "content-type": "application/x-ndjson; charset=utf-8" };
const asText = (line: object) => `${JSON.stringify(line)}\n`;

async function serve(context: Context, hub: World, tell: () => Tell, missing: Set<string>) {
  const handle = async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace("/eve/v1/", "") + url.search;
    const [, session] = /^session\/([^/]+)\/stream/.exec(path) ?? [];
    if (session) {
      const lines = linesOf(hub, session);
      const from = Number(url.searchParams.get("startIndex") ?? 0);
      return route.fulfill({
        status: 200,
        headers: {
          ...STREAM,
          "x-eve-session-id": session,
          "x-eve-stream-format": "ndjson",
          "x-eve-stream-tail-index": String(lines.length - 1),
          "x-eve-stream-version": "27",
        },
        body: lines.slice(from).map(asText).join(""),
      });
    }
    const sent = request.postDataBuffer()?.toString();
    const isJson = sent?.startsWith("{") || sent?.startsWith("[");
    const before = new Map(hub.chats.map(({ id, lines = [] }) => [`s-${id}`, lines.length]));
    const { status, body } = answer(hub, request.method(), path, isJson && JSON.parse(sent ?? ""));
    if ((body as { code?: string }).code === "not_found")
      missing.add(`${request.method()} ${path}`);
    await route.fulfill({
      status,
      contentType: "application/json",
      body: JSON.stringify(body),
    });
    for (const [id, had] of before) {
      const more = linesOf(hub, id).slice(had);
      if (more.length) await tell()(id, more.map(asText));
    }
  };
  await context.route("**/eve/v1/**", handle);
}
type Tell = (session: string, lines: string[]) => Promise<void>;

// ---- One picture

/** Nothing has changed on the page for a moment, its letters are here, and so are its pictures. */
async function settled(): Promise<void> {
  await document.fonts.ready;
  await new Promise<void>((done) => {
    // A question that has just come is faint until it can be pressed (`useHeld` in src/ui.tsx).
    const look = (): unknown =>
      document.querySelector('[inert][style*="pointer-events"]') ? wait() : done();
    let quiet: ReturnType<typeof setTimeout>;
    const wait = () => {
      clearTimeout(quiet);
      quiet = setTimeout(look, 300);
    };
    wait();
    const watch = new MutationObserver(wait);
    watch.observe(document, { subtree: true, childList: true, attributes: true });
    setTimeout(done, 4000);
  });
  await Promise.all([...document.images].map((image) => image.decode().catch(() => {})));
}

/** The page that shows in the Mac app's own Browser. */
const SITE = readFileSync(join(import.meta.dirname, "loftworks.html"), "utf8");
const LOFT = readFileSync(join(import.meta.dirname, "loftworks.svg"), "utf8");
/** What the app's small picture has of that page. */
function seenOf(page?: string): string {
  const [, , width, height] = page?.split(" ") ?? [];
  const svg = page
    ? LOFT.replace(
        /width=.*? viewBox=".*?"/,
        `width="${width}" height="${height}" viewBox="${page}"`,
      )
    : LOFT;
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
}
const seatKept = ({ seat }: World) => ({ "oryxa.seat": { person: RIYA, ...seat } });

/** Opens a screen, goes the way to its state, and does `act` there. `notes` is what went wrong on the way. */
async function visit<T>(
  browser: Browser,
  origin: string,
  shot: Shot,
  act: (page: Page) => Promise<T>,
): Promise<{ notes: string[]; gave: T }> {
  const { look, screen, size } = shot;
  const [width, height] = size;
  const hub = world(screen.world);
  const notes = new Set<string>();
  const missing = new Set<string>();
  const context = await browser.newContext({
    viewport: { width, height },
    colorScheme: look,
    locale: "en-GB",
    timezoneId: "Asia/Kolkata",
    permissions: ["notifications"],
    // The only place that says the version before the bridge does.
    userAgent: `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36 OryxaHubMac/${hub.mac.version}`,
  });
  try {
    await context.clock.setFixedTime(new Date(hub.now));
    const file = `${screen.behind ?? "frost"}-${look}.webp`;
    const given: Given = {
      mac: hub.mac,
      look,
      storage: {
        ...seatKept(hub),
        // Picked, as the drawings have it in Settings.
        "oryxa.look": { person: RIYA, look },
        ...hub.storage,
      },
      site: SITE,
      seen: seenOf(screen.page),
      buttons: screen.buttons ?? null,
      css: styles(dataUrl(join(import.meta.dirname, file), "webp")),
    };
    await context.addInitScript(prepare, given);
    const page = await context.newPage();
    const tell: Tell = (session, lines) =>
      page.evaluate(([to, more]) => window.standTells?.(to, more), [session, lines] as const);
    await serve(context, hub, () => tell, missing);
    await serveRooms(browser, context, look);
    await serveComputer(browser, context, look, screen.computer);
    page.setDefaultTimeout(STEP_MS);
    page.on("pageerror", (error) => notes.add(`error: ${error.message.split("\n")[0]}`));
    await page.goto(origin + screen.path, { waitUntil: "load", timeout: LOAD_MS });
    await page.evaluate(settled);
    try {
      await screen.steps?.(page);
      await page.evaluate(settled);
    } catch (error) {
      const said = stripVTControlCharacters((error as Error).message);
      const [first, ...rest] = said.split("\n");
      const at = rest.find((line) => line.includes("waiting for")) ?? "";
      notes.add(`the way there stopped: ${first} ${at.trim()}`);
    }
    if (missing.size) notes.add(`the stand has no answer to ${[...missing].join(", ")}`);
    const gave = await act(page);
    return { gave, notes: [...notes] };
  } finally {
    await context.close();
  }
}

async function draw(page: Page) {
  // What was pressed last is not pointed at any more.
  await page.mouse.move(-1, -1);
  await page.evaluate(hideFocus);
  const picture = await page.screenshot({ animations: "disabled" });
  return { picture, faults: await page.evaluate(faults) };
}

/** What is pressed, or typed, as a person does it. */
async function use(page: Page): Promise<string[]> {
  const found = given.press ? await covered(page) : [];
  return given.walk ? [...found, ...(await kept(page, () => page.evaluate(settled)))] : found;
}

// ---- All of them

const boxWords = ({ x, y, width, height, pixels }: Box) =>
  `${x},${y} ${width}x${height} (${pixels})`;

async function main() {
  if (given.list || (!given.all && !positionals.length)) {
    for (const [name, { path, later, board }] of Object.entries(SCREENS))
      console.log(
        `${name.padEnd(18)} ${board ? `(${board})` : path}${later ? `   waits for ${later}` : ""}`,
      );
    return;
  }
  const queue = shots();
  if (!queue.length) return;
  const out = resolve(given.out);
  mkdirSync(out, { recursive: true });
  const { chromium } = await playwright();
  const quiet = { configFile: false, root: WEB, logLevel: "error" } as const;
  const server = given.built
    ? await preview({ ...quiet, preview: { port: 0, host: "127.0.0.1" } })
    : await createServer({
        ...quiet,
        // Its own, so that a dev server beside it keeps its cache.
        cacheDir: join(WEB, "node_modules/.vite-visual"),
        plugins: [react()],
        server: { port: 0, host: "127.0.0.1", hmr: false, watch: null },
      }).then((dev) => dev.listen());
  const origin = server.resolvedUrls?.local[0].replace(/\/$/, "") ?? "";
  const browser = await chromium.launch();
  try {
    // Vite makes the app's packages ready as they are first asked for, and loads the page again then.
    if (!given.built) await visit(browser, origin, queue[0], draw);
    const work = async () => {
      for (let shot = queue.shift(); shot; shot = queue.shift())
        await one(browser, origin, out, shot);
    };
    await Promise.all(Array.from({ length: AT_ONCE }, work));
  } finally {
    await browser.close();
    await server.close();
  }
}

async function one(browser: Browser, origin: string, out: string, shot: Shot) {
  const { name, look, size, compares, screen } = shot;
  const lines: string[] = [];
  const file = join(out, `${name}${upper(look)}${compares ? "" : `-${size.join("x")}`}.png`);
  const title = `${name.padEnd(18)} ${look.padEnd(5)}`;
  try {
    if (given.press || given.walk) {
      const { gave, notes } = await visit(browser, origin, shot, use);
      const says = gave.length || notes.length ? "" : "   right";
      console.log([`${title} ${size.join("x")}${says}`, ...notes, ...gave].join("\n    "));
      return;
    }
    const {
      gave: { picture, faults },
      notes,
    } = await visit(browser, origin, shot, draw);
    const drawn = compares ? await drawnOf(browser, shot) : undefined;
    if (drawn) {
      const { percent, boxes, sheet } = compare(picture, drawn);
      writeFileSync(file, sheet);
      const where = boxes.slice(0, 5).map(boxWords).join("  ");
      lines.push(`${title} ${percent.toFixed(2).padStart(6)}%  ${where}`, file);
    } else {
      writeFileSync(file, picture);
      lines.push(`${title} ${compares ? "no drawn picture" : size.join("x")}`, file);
    }
    if (screen.later) lines.push(`waits for ${screen.later}`);
    lines.push(...notes, ...faults);
  } catch (error) {
    lines.push(`${title} failed`, (error as Error).message);
  }
  console.log(lines.join("\n    "));
}

await main();
process.exit(0);
