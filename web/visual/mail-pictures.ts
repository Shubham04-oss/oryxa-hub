// Draws what goes along with a mail and writes agent/lib/email-pictures.ts. By hand, when a stamp or a face has
// changed; no part of the build. It needs Playwright (README.md), numpy and Pillow, as web/mascot/render.py does, and
// pyoxipng:
//   node web/visual/mail-pictures.ts
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { served } from "./shoot.ts";

// 256 colours make each a third as large, and nobody sees it. Each next one is taken where the pixels are worst
// served, so that a soft shadow, which is a hundred shades of almost nothing, keeps its own.
const PALETTE = `import io, sys
import numpy as np
import oxipng
from PIL import Image
im = np.asarray(Image.open(sys.stdin.buffer).convert("RGBA"))
seen, which, many = np.unique(im.reshape(-1, 4), axis=0, return_inverse=True, return_counts=True)
alpha = seen[:, 3:].astype(np.float32)
# What shows over white and over black, which is what anybody sees of it.
over = np.hstack([seen[:, :3] * alpha / 255, seen[:, :3] * alpha / 255 + 255 - alpha]).astype(np.float32)
weight = np.sqrt(many).astype(np.float32)
# Nothing at all comes first, and stays as it is.
few, far = [np.array([0, 0, 0, 255, 255, 255], np.float32)], np.full(len(over), np.inf, np.float32)
for _ in range(min(255, len(over))):
    far = np.minimum(far, ((over - few[-1]) ** 2).sum(1))
    few.append(over[(far * weight).argmax()])
few = np.stack(few)
for _ in range(12):
    near = np.concatenate([((part[:, None] - few) ** 2).sum(2).argmin(1) for part in np.array_split(over, len(over) // 4096 + 1)])
    total = np.bincount(near, weight, len(few))
    mean = np.stack([np.bincount(near, weight * one, len(few)) for one in over.T], 1) / np.maximum(total, 1e-6)[:, None]
    few[1:] = np.where(total[1:, None] > 0, mean[1:], few[1:])
clear = 255 - (few[:, 3:] - few[:, :3]).mean(1)
colours = np.hstack([few[:, :3] * 255 / np.maximum(clear, 1)[:, None], clear[:, None]]).round().clip(0, 255).astype(np.uint8)
# In a shadow each pixel takes one of its two nearest by turns, or its shades would show as steps.
far = np.concatenate([((part[:, None] - few) ** 2).sum(2) for part in np.array_split(over, len(over) // 4096 + 1)]) ** 0.5
two = np.argsort(far, 1)[:, :2]
one, other = np.take_along_axis(far, two, 1).T
share = np.where(alpha[:, 0] < 40, one / np.maximum(one + other, 1e-6), 0)
turn = np.array([[0, 8, 2, 10], [12, 4, 14, 6], [3, 11, 1, 9], [15, 7, 13, 5]]) / 16 + 1 / 32
where = which.reshape(im.shape[:2])
turns = np.tile(turn, (im.shape[0] // 4 + 1, im.shape[1] // 4 + 1))[: im.shape[0], : im.shape[1]]
out = Image.fromarray(np.where(share[where] > turns, two[where, 1], two[where, 0]).astype(np.uint8), "P")
out.putpalette(colours.tobytes(), "RGBA")
png = io.BytesIO()
out.save(png, "PNG")
# The same picture, an eighth smaller than Pillow packs it.
sys.stdout.buffer.write(oxipng.optimize_from_memory(png.getvalue(), level=4))`;

const drawn = await served(async (browser, origin) => {
  // Twice its size, for a sharp screen, and all of it in sight: what the page cuts off would be empty.
  const page = await (
    await browser.newContext({ deviceScaleFactor: 2, viewport: { width: 800, height: 8000 } })
  ).newPage();
  await page.goto(`${origin}/visual/parts.html?board=MailPictures`);
  await page.addStyleTag({ content: "html, body, #root { background: none !important }" });
  const all: [string, string][] = [];
  for (const look of ["light", "dark"] as const) {
    await page.evaluate((one) => {
      document.documentElement.dataset.look = one;
    }, look);
    await page.waitForFunction(() => [...document.images].every((one) => one.complete), undefined);
    // A stamp's paper is white in the dark too.
    const which = look === "light" ? "[data-picture]" : "[data-scene]";
    for (const one of await page.locator(which).all()) {
      const png = await one.screenshot({ omitBackground: true });
      const small = execFileSync("python3", ["-c", PALETTE], { input: png });
      const name = await one.getAttribute("data-picture");
      all.push([look === "light" ? `${name}` : `${name}-dark`, small.toString("base64")]);
    }
  }
  return all;
});

writeFileSync(
  join(import.meta.dirname, "../../agent/lib/email-pictures.ts"),
  `// What goes along with a mail, as PNGs at twice their size: a mail app shows no SVG, and the hub's links to none.
// Drawn by web/visual/mail-pictures.ts from the app's own parts; nobody writes here by hand.
import type { PictureName } from "#lib/email-html.ts";

export const PICTURES: Record<PictureName, string> = {
${drawn.map(([name, png]) => `  ${/\W/.test(name) ? JSON.stringify(name) : name}:\n    "${png}",`).join("\n")}
};
`,
);
console.log(
  `${drawn.length} pictures, ${Math.round(drawn.reduce((sum, [, png]) => sum + png.length, 0) / 1024)} KB`,
);
