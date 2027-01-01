// The plans of the two rooms, as the drawings have them on their cards: the hub reads such files from the
// person's cloud computer (`POST pictures`). They go with the look, as the drawn ones do.
import type { Browser, Context } from "playwright";
import type { Look } from "./screens.ts";

const INK: Record<Look, [table: string, chair: string]> = {
  dark: ["#f5f5f7", "#ffffff26"],
  light: ["#1d1d1f", "#00000014"],
};
const seats = (...at: [x: number, y: number][]) =>
  at.map(([x, y]) => `<circle cx="${x}" cy="${y}" r="11"/>`).join("");
/** Each by its name on the computer: the table, and its six chairs. */
const PLANS: Record<string, [table: string, chairs: string]> = {
  "deskhouse.png": [
    '<rect x="80" y="50" width="120" height="50" rx="10"/>',
    seats([105, 34], [140, 34], [175, 34], [105, 116], [140, 116], [175, 116]),
  ],
  "cutting-room.png": [
    '<circle cx="140" cy="75" r="33"/>',
    seats([140, 24], [140, 126], [96, 49], [184, 49], [96, 101], [184, 101]),
  ],
};
const SIZE = { width: 280, height: 150 };

async function draw(browser: Browser, name: string, look: Look): Promise<Buffer> {
  const [table, chairs] = PLANS[name];
  const [ink, chair] = INK[look];
  const context = await browser.newContext({ viewport: SIZE, deviceScaleFactor: 4 });
  try {
    const page = await context.newPage();
    const screen = '<rect x="252" y="42" width="8" height="66" rx="4"/>';
    await page.setContent(
      `<body style="margin:0"><svg width="280" height="150" style="display:block"><g fill="${ink}">${table}${screen}</g><g fill="${chair}">${chairs}</g></svg>`,
    );
    return await page.screenshot({ omitBackground: true });
  } finally {
    await context.close();
  }
}

const drawn = new Map<string, Promise<Buffer>>();

/** Answers what the app asks for the picture of a choice. */
export async function serveRooms(browser: Browser, context: Context, look: Look) {
  await context.route("**/eve/v1/hub/pictures", async (route) => {
    const { path } = JSON.parse(route.request().postDataBuffer()?.toString() ?? "{}");
    const name = String(path).split("/").at(-1) ?? "";
    if (!Object.hasOwn(PLANS, name)) return route.fulfill({ status: 404, body: "{}" });
    const key = `${name} ${look}`;
    const plan = drawn.get(key) ?? draw(browser, name, look);
    drawn.set(key, plan);
    await route.fulfill({ status: 200, contentType: "image/png", body: await plan });
  });
}
